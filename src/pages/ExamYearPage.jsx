import React, { useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import Formula from "../components/Formula";
import * as api from "../lib/api";
import { setPractice } from "../lib/store";

const TYPE_LABEL = {
  single: "选择题",
  judge: "判断题",
  truefalse: "判断题",
  blank: "填空题",
  calc: "计算题",
  proof: "证明题",
};

const PAPER_ORDER = new Map([
  ["考研数学（一）", 1],
  ["考研数学（二）", 2],
  ["考研数学（三）", 3],
  ["全国大学生数学竞赛", 4],
]);

function paperRank(paper) {
  return PAPER_ORDER.get(paper) ?? 99;
}

function comparePapers(left, right) {
  return paperRank(left.paper) - paperRank(right.paper)
    || String(left.paper).localeCompare(String(right.paper), "zh-CN");
}

function paperSubtitle(group) {
  if (group.exam_type === "考研" || String(group.paper).startsWith("考研")) return "考研";
  if (group.exam_type === "竞赛" || String(group.paper).includes("竞赛")) return "竞赛";
  return "";
}

function paperPath(year, paper) {
  return `/exam/${year}/${encodeURIComponent(paper)}`;
}

function idsOf(items) {
  return (items || []).map((item) => item.id);
}

export default function ExamYearPage() {
  const params = useParams();
  const navigate = useNavigate();
  const year = Number.parseInt(params.year, 10);
  const validYear = Number.isInteger(year) && year >= 1980 && year <= 2100;
  const paper = params.paper ? String(params.paper) : "";
  const isPaperPage = Boolean(paper);
  const [papers, setPapers] = useState([]);
  const [paperItems, setPaperItems] = useState([]);
  const [yearItems, setYearItems] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!validYear) {
      setPapers([]);
      setPaperItems([]);
      setYearItems([]);
      setSelectedIds([]);
      setLoading(false);
      setErr("年份无效");
      return undefined;
    }

    let alive = true;
    setLoading(true);
    setErr("");
    setPapers([]);
    setPaperItems([]);
    setYearItems([]);
    setSelectedIds([]);

    (async () => {
      const data = await api.examPapers();
      const nextPapers = (data.items || [])
        .filter((item) => Number(item.year) === year)
        .sort(comparePapers);
      if (!nextPapers.length) throw new Error(`${year} 年暂时没有可练习的真题`);

      if (isPaperPage) {
        const target = nextPapers.find((item) => item.paper === paper);
        if (!target) throw new Error(`${year} 年没有「${paper}」这份卷别`);
        const detail = await api.examPaperQuestions(year, target.paper);
        if (!alive) return;
        const items = detail.items || [];
        setPapers(nextPapers);
        setPaperItems(items);
        setSelectedIds(idsOf(items));
        return;
      }

      const details = await Promise.all(
        nextPapers.map((item) => api.examPaperQuestions(year, item.paper)),
      );
      if (!alive) return;
      const items = details.flatMap((detail) => detail.items || []);
      setPapers(nextPapers);
      setYearItems(items);
      setSelectedIds(idsOf(items));
    })()
      .catch((error) => {
        if (alive) setErr(error.message || "真题读取失败");
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => { alive = false; };
  }, [isPaperPage, paper, validYear, year]);

  useEffect(() => {
    const previousTitle = document.title;
    if (!validYear) {
      document.title = "高数题库 · 历年真题";
    } else if (isPaperPage) {
      document.title = `高数题库 · ${year} · ${paper}`;
    } else {
      document.title = `高数题库 · ${year} 年历年真题`;
    }
    return () => { document.title = previousTitle; };
  }, [isPaperPage, paper, validYear, year]);

  const allIds = useMemo(
    () => (isPaperPage ? idsOf(paperItems) : idsOf(yearItems)),
    [isPaperPage, paperItems, yearItems],
  );
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const total = papers.reduce(
    (sum, item) => sum + (Number(item.question_count) || 0),
    0,
  );
  const selectedPaper = papers.find((item) => item.paper === paper);
  const allSelected = allIds.length > 0 && selectedIds.length === allIds.length;

  const startPractice = (ids, suffix) => {
    if (!ids.length) return;
    setPractice({
      ids,
      index: 0,
      source: `${year} 年历年真题${suffix ? `（${suffix}）` : ""}`,
      why: {},
      notices: [],
      aiMode: "",
    });
    navigate(`/practice/${ids[0]}`);
  };

  const toggleQuestion = (id) => {
    setSelectedIds((current) => (
      current.includes(id)
        ? current.filter((value) => value !== id)
        : [...current, id]
    ));
  };

  if (loading) {
    return (
      <div className="container-narrow practice-page exam-year-page">
        <div className="notice exam-paper-loading">
          正在读取 {validYear ? `${year} 年` : ""}
          {isPaperPage && paper ? `「${paper}」` : ""} 真题…
        </div>
      </div>
    );
  }

  if (err) {
    return (
      <div className="container-narrow practice-page exam-year-page">
        <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>
          {err}
          <Link
            className="btn btn-sm"
            to={validYear ? `/exam/${year}` : "/practice/start?mode=exam"}
            style={{ marginLeft: 10 }}
          >
            {validYear && isPaperPage ? "返回卷别列表" : "返回年份列表"}
          </Link>
        </div>
      </div>
    );
  }

  if (isPaperPage) {
    const paperTotal = selectedPaper?.question_count ?? paperItems.length;
    return (
      <div
        className="container-narrow practice-page exam-year-page exam-paper-page"
        data-exam-year={year}
        data-exam-paper={paper}
      >
        <div className="exam-year-topbar">
          <Link className="exam-year-back" to={`/exam/${year}`}>
            <span aria-hidden="true">‹</span>
            返回 {year} 年卷别列表
          </Link>
          <span className="dim xs">共 {paperTotal} 题</span>
        </div>

        <header className="exam-year-hero exam-paper-hero">
          <div className="label">历年真题 · {year}</div>
          <h1 className="h1">{paper}</h1>
          <p className="dim">
            {paperSubtitle(selectedPaper || { paper, exam_type: "" })}
            <span aria-hidden="true"> · </span>
            {paperTotal} 道题，按本卷顺序列出。
          </p>
        </header>

        <div className="exam-year-toolbar" role="group" aria-label="本卷练习操作">
          <button
            type="button"
            className={`btn btn-sm${allSelected ? " btn-primary" : ""}`}
            aria-pressed={allSelected}
            onClick={() => setSelectedIds(allIds)}
          >
            全选本卷
          </button>
          <span className="dim xs">已选 {selectedIds.length} / {paperTotal} 道</span>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={selectedIds.length === 0}
            onClick={() => startPractice(selectedIds, `${paper} 选中 ${selectedIds.length} 道`)}
          >
            练习选中的 {selectedIds.length} 道
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => startPractice(allIds, `${paper} 本卷全部`)}
          >
            本卷全部练习
          </button>
        </div>

        <div className="exam-year-question-list">
          {paperItems.map((item, index) => {
            const checked = selected.has(item.id);
            return (
              <label
                key={item.id}
                className={`exam-year-question${checked ? " is-checked" : ""}`}
                data-question-id={item.id}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  aria-label={`选择 ${year} 年 ${paper} 第 ${index + 1} 题`}
                  onChange={() => toggleQuestion(item.id)}
                />
                <span className="exam-year-question-copy">
                  <span className="exam-year-question-meta">
                    <strong>第 {index + 1} 题</strong>
                    <span className="tag">
                      {TYPE_LABEL[item.type] || item.type || "题目"}
                    </span>
                    <span className="tag">难度 L{item.level}</span>
                    <span className="dim xs">
                      {item.kp_main || "未分类知识点"}
                    </span>
                    <span className="dim xs num">{item.id}</span>
                  </span>
                  <Formula className="exam-year-stem" text={item.stem} />
                </span>
              </label>
            );
          })}
        </div>

        <div
          className="exam-year-toolbar exam-year-toolbar-bottom"
          role="group"
          aria-label="底部本卷练习操作"
        >
          <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(allIds)}>
            全选本卷
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            disabled={selectedIds.length === 0}
            onClick={() => startPractice(selectedIds, `${paper} 选中 ${selectedIds.length} 道`)}
          >
            练习选中的 {selectedIds.length} 道
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => startPractice(allIds, `${paper} 本卷全部`)}
          >
            本卷全部练习
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className="container-narrow practice-page exam-year-page"
      data-exam-year={year}
      data-exam-level="papers"
    >
      <div className="exam-year-topbar">
        <Link className="exam-year-back" to="/practice/start?mode=exam">
          <span aria-hidden="true">‹</span>
          返回年份列表
        </Link>
        <span className="dim xs">共 {total} 题 · {papers.length} 个卷别</span>
      </div>

      <header className="exam-year-hero">
        <div className="label">历年真题</div>
        <h1 className="h1">{year} 年</h1>
        <p className="dim">选择卷别查看题目；整年练习按本年全部 {total} 道题计。</p>
      </header>

      <div className="exam-year-toolbar" role="group" aria-label="整年练习操作">
        <button
          type="button"
          className={`btn btn-sm${allSelected ? " btn-primary" : ""}`}
          aria-pressed={allSelected}
          onClick={() => setSelectedIds(allIds)}
        >
          全选本年
        </button>
        <span className="dim xs">已选 {selectedIds.length} / {total} 道</span>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={selectedIds.length === 0}
          onClick={() => startPractice(selectedIds, `选中 ${selectedIds.length} 道`)}
        >
          练习选中的 {selectedIds.length} 道
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => startPractice(allIds, "本年全部")}
        >
          本年全部练习
        </button>
      </div>

      <div className="exam-paper-cards" aria-label={`${year} 年卷别`}>
        {papers.map((group) => {
          const subtitle = paperSubtitle(group);
          return (
            <Link
              key={`${group.year}-${group.paper}`}
              className="exam-paper-card"
              to={paperPath(year, group.paper)}
              data-paper={group.paper}
            >
              <span className="exam-paper-card-copy">
                <strong>{group.paper}</strong>
                {subtitle && <span className="exam-paper-card-subtitle">{subtitle}</span>}
              </span>
              <span className="exam-paper-card-count">{group.question_count} 题</span>
              <span className="exam-paper-card-arrow" aria-hidden="true">›</span>
            </Link>
          );
        })}
      </div>

      <div
        className="exam-year-toolbar exam-year-toolbar-bottom"
        role="group"
        aria-label="底部整年练习操作"
      >
        <button type="button" className="btn btn-sm" onClick={() => setSelectedIds(allIds)}>
          全选本年
        </button>
        <button
          type="button"
          className="btn btn-sm btn-primary"
          disabled={selectedIds.length === 0}
          onClick={() => startPractice(selectedIds, `选中 ${selectedIds.length} 道`)}
        >
          练习选中的 {selectedIds.length} 道
        </button>
        <button type="button" className="btn btn-sm" onClick={() => startPractice(allIds, "本年全部")}>
          本年全部练习
        </button>
      </div>
    </div>
  );
}
