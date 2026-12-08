#!/usr/bin/env python3
"""Export rendered questions to the mobile seed file.

Usage:
    python scripts/export_seed.py
    python scripts/export_seed.py --database "%LOCALAPPDATA%/GaoshuTiku/data/questions.db"
    python scripts/export_seed.py --include-deleted --version 2026-12-08.1

The mobile application only reads the generated files under ``public/``.
Image files are static assets and must be placed in ``public/images/`` before
the application is built or deployed.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sqlite3
from datetime import date
from pathlib import Path
from typing import Any


PROJECT_ROOT = Path(__file__).resolve().parent.parent
LOCAL_APP_DATA = Path(os.environ.get("LOCALAPPDATA", ""))
DEFAULT_DATABASE_PATH = LOCAL_APP_DATA / "GaoshuTiku" / "data" / "questions.db"
DEFAULT_KNOWLEDGE_PATH = Path(
    os.environ.get("GAOSHU_RECOMMENDER_ROOT", r"D:\gaoshu-recommender")
) / "data" / "knowledge_points.json"
SEED_PATH = PROJECT_ROOT / "public" / "seed-questions.json"
VERSION_PATH = PROJECT_ROOT / "public" / "seed-version.json"
IMAGES_PATH = PROJECT_ROOT / "public" / "images"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--database",
        type=Path,
        default=DEFAULT_DATABASE_PATH,
        help="Questions database. Defaults to %%LOCALAPPDATA%%/GaoshuTiku/data/questions.db",
    )
    parser.add_argument(
        "--knowledge",
        type=Path,
        default=DEFAULT_KNOWLEDGE_PATH,
        help="Desktop knowledge point mapping JSON",
    )
    parser.add_argument(
        "--version",
        default="",
        help="Explicit seed version. Defaults to YYYY-MM-DD.<sequence>.",
    )
    parser.add_argument(
        "--include-deleted",
        action="store_true",
        help="Include rows whose deleted_at is set. Used only for an explicit export contract.",
    )
    return parser.parse_args()


def parse_json_array(value: Any) -> list[str]:
    if isinstance(value, list):
        return [str(item) for item in value if str(item).strip()]
    if value is None:
        return []
    text = str(value).strip()
    if not text:
        return []
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return []
    if not isinstance(parsed, list):
        return []
    return [str(item) for item in parsed if str(item).strip()]


def parse_images(value: Any) -> list[str]:
    """Accept either a JSON array or the legacy comma-separated DB value."""
    if isinstance(value, list):
        values = value
    elif value is None:
        return []
    else:
        text = str(value).strip()
        if not text:
            return []
        try:
            parsed = json.loads(text)
        except json.JSONDecodeError:
            values = text.split(",")
        else:
            values = parsed if isinstance(parsed, list) else []

    images: list[str] = []
    seen: set[str] = set()
    for value in values:
        name = str(value).strip().replace("\\", "/").rsplit("/", 1)[-1]
        if name and name not in seen:
            images.append(name)
            seen.add(name)
    return images


def read_existing_version() -> dict[str, Any]:
    try:
        data = json.loads(VERSION_PATH.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError, OSError):
        return {}
    return data if isinstance(data, dict) else {}


def next_version(existing: dict[str, Any], sha256: str, explicit: str) -> str:
    if explicit.strip():
        return explicit.strip()

    current = str(existing.get("version") or "").strip()
    if current and str(existing.get("sha256") or "").lower() == sha256:
        return current

    today = date.today().isoformat()
    sequence = 1
    match = re.fullmatch(rf"{re.escape(today)}\.(\d+)", current)
    if match:
        sequence = int(match.group(1)) + 1
    return f"{today}.{sequence}"


def load_rows(database_path: Path, include_deleted: bool) -> list[sqlite3.Row]:
    connection = sqlite3.connect(
        f"file:{database_path.as_posix()}?mode=ro",
        uri=True,
    )
    connection.row_factory = sqlite3.Row
    try:
        deleted_clause = "" if include_deleted else " AND deleted_at IS NULL"
        return connection.execute(
            f"""
            SELECT id, stem, options, answer, solution, type, level,
                   kp_main, source, kp_rel, images,
                   exam_year, exam_type, exam_org, deleted_at
            FROM questions
            WHERE proof_state = 'rendered'{deleted_clause}
            ORDER BY id
            """
        ).fetchall()
    finally:
        connection.close()


def main() -> None:
    args = parse_args()
    database_path = args.database.resolve()
    knowledge_path = args.knowledge.resolve()

    if not database_path.is_file():
        raise SystemExit(f"找不到源题库：{database_path}")
    if not knowledge_path.is_file():
        raise SystemExit(f"找不到知识点映射：{knowledge_path}")

    knowledge_points = json.loads(knowledge_path.read_text(encoding="utf-8"))
    rows = load_rows(database_path, args.include_deleted)
    missing_chapters: set[str] = set()
    referenced_images: set[str] = set()
    questions: list[dict[str, Any]] = []

    for row in rows:
        kp = str(row["kp_main"] or "").strip()
        chapter = str((knowledge_points.get(kp) or {}).get("chapter") or "").strip()
        if not chapter:
            missing_chapters.add(kp or "(空知识点)")
            chapter = "未分类"

        images = parse_images(row["images"])
        referenced_images.update(images)
        questions.append(
            {
                "id": str(row["id"]),
                "stem": str(row["stem"] or ""),
                "options": parse_json_array(row["options"]),
                "answer": str(row["answer"] or ""),
                "solution": parse_json_array(row["solution"]),
                "type": str(row["type"] or ""),
                "level": int(row["level"]),
                "chapter": chapter,
                "kp": kp,
                "source": str(row["source"] or ""),
                "tags": parse_json_array(row["kp_rel"]),
                "images": images,
                "exam_year": int(row["exam_year"]) if row["exam_year"] is not None else None,
                "exam_type": str(row["exam_type"] or ""),
                "exam_org": str(row["exam_org"] or ""),
                "deleted_at": row["deleted_at"],
            }
        )

    if missing_chapters:
        missing = "、".join(sorted(missing_chapters))
        raise SystemExit(f"以下知识点没有章节映射：{missing}")

    public_images = {
        item.name for item in IMAGES_PATH.iterdir() if item.is_file()
    } if IMAGES_PATH.is_dir() else set()
    missing_images = sorted(referenced_images - public_images)
    if missing_images:
        raise SystemExit(
            "public/images 缺少以下被引用图片：\n" + "\n".join(missing_images)
        )

    ids = [question["id"] for question in questions]
    if len(ids) != len(set(ids)):
        raise SystemExit("导出结果包含重复题目 id")

    seed_content = json.dumps(
        questions,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    digest = hashlib.sha256(seed_content.encode("utf-8")).hexdigest()
    version = next_version(read_existing_version(), digest, args.version)
    version_content = json.dumps(
        {
            "version": version,
            "count": len(questions),
            "sha256": digest,
        },
        ensure_ascii=False,
        indent=2,
    ) + "\n"

    SEED_PATH.parent.mkdir(parents=True, exist_ok=True)
    SEED_PATH.write_text(seed_content, encoding="utf-8")
    VERSION_PATH.write_text(version_content, encoding="utf-8")

    question_with_images = sum(bool(question["images"]) for question in questions)
    print(f"已导出 {len(questions)} 道题到 {SEED_PATH}")
    print(f"带图题 {question_with_images} 道，引用图片 {len(referenced_images)} 个文件")
    print(f"版本 {version}，sha256 {digest}")


if __name__ == "__main__":
    main()
