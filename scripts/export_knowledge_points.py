#!/usr/bin/env python3
"""Reconcile the mobile knowledge-point map with the live question database."""

from __future__ import annotations

import argparse
import json
import os
import re
import sqlite3
from pathlib import Path


PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_DATABASE = (
    Path(os.environ.get("LOCALAPPDATA", ""))
    / "GaoshuTiku"
    / "data"
    / "questions.db"
)
DEFAULT_OUTPUT = PROJECT_ROOT / "src" / "data" / "knowledgePoints.json"
DEFAULT_SOURCE = Path(
    os.environ.get("GAOSHU_RECOMMENDER_ROOT", r"D:\gaoshu-recommender")
) / "data" / "knowledge_points.json"


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--database", type=Path, default=DEFAULT_DATABASE)
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    parser.add_argument("--source", type=Path, default=DEFAULT_SOURCE)
    return parser.parse_args()


def classify(name: str) -> tuple[str, str]:
    if re.search(r"微分方程|齐次|非齐次|特征根|常系数|可分离|可降阶|欧拉", name):
        return "第七章 微分方程", "拓展题型"
    if re.search(r"旋转体|弧长|曲面面积|质心|形心|压力|引力|做功|定积分的应用", name):
        return "第六章 定积分的应用", "拓展题型"
    if re.search(r"定积分|变上限|积分不等式|积分中值|黎曼和|反常积分", name):
        return "第五章 定积分", "拓展题型"
    if re.search(r"不定积分|分部积分|换元积分|有理函数|原函数", name):
        return "第四章 不定积分", "拓展题型"
    if re.search(r"中值定理|泰勒|拉格朗日|柯西中值|洛必达|极值|最值|渐近线|凹凸|单调性", name):
        return "第三章 微分中值定理与导数的应用", "拓展题型"
    if re.search(r"导数|微分|切线|法线|曲率|隐函数|参数方程", name):
        return "第二章 导数与微分", "拓展题型"
    return "第一章 函数与极限", "拓展题型"


def main() -> None:
    args = parse_args()
    output = args.output.resolve()
    source = args.source.resolve()
    existing = json.loads(source.read_text(encoding="utf-8"))
    if not isinstance(existing, dict):
        raise SystemExit("desktop knowledge_points.json must be an object")

    connection = sqlite3.connect(
        f"file:{args.database.resolve().as_posix()}?mode=ro",
        uri=True,
    )
    try:
        names = {
            str(row[0]).strip()
            for row in connection.execute(
                "SELECT DISTINCT kp_main FROM questions "
                "WHERE deleted_at IS NULL AND proof_state='rendered' "
                "AND kp_main IS NOT NULL AND TRIM(kp_main)<>''"
            )
        }
        for (raw_tags,) in connection.execute(
            "SELECT kp_rel FROM questions "
            "WHERE deleted_at IS NULL AND proof_state='rendered'"
        ):
            try:
                tags = json.loads(raw_tags or "[]")
            except json.JSONDecodeError:
                continue
            if isinstance(tags, list):
                names.update(str(tag).strip() for tag in tags if str(tag).strip())
    finally:
        connection.close()

    missing = sorted(name for name in names if name not in existing)
    if missing:
        raise SystemExit(
            "database knowledge points are missing from desktop catalog: "
            + " | ".join(missing)
        )

    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(
        json.dumps(existing, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )
    print(f"DATABASE_KP={len(names)}")
    print(f"SOURCE={source}")
    print("ADDED_KP=0")
    print(f"TOTAL_KP={len(existing)}")
    print(f"OUTPUT={output}")


if __name__ == "__main__":
    main()
