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

function questionIdsOf(groups) {
  return groups.flatMap((group) => group.items.map((item) => item.id));
}

export default function ExamYearPage() {
  const params = useParams();
  const navigate = useNavigate();
  const year = Number.parseInt(params.year, 10);
  const validYear = Number.isFinite(year);
  const [groups, setGroups] = useState([]);
  const [selectedIds, setSelectedIds] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!validYear) {
      setLoading(false);
      setErr("年份无效");
      return undefined;
    }
    let alive = true;
    setLoading(true);
    setErr("");
    api.examPapers()
      .then(async (data) => {
        const papers = (data.items || []).filter((paper) => Number(paper.year) === year);
        if (!papers.length) throw new Error(`${year} 年暂时没有可练习的真题`);
        const details = await Promise.all(
          papers.map((paper) => api.examPaperQuestions(year, paper.paper)),
        );
        if (!alive) return;
        const nextGroups = details.map((detail, index) => ({
          ...papers[index],
          items: detail.items || [],
          count: detail.count ?? (detail.items || []).length,
        }));
        setGroups(nextGroups);
        setSelectedIds(questionIdsOf(nextGroups));
      })
      .catch((error) => {
        if (alive) setErr(error.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, [validYear, year]);

  useEffect(() => {
    const previousTitle = document.title;
    document.title = validYear ? `高数题库 · ${year} 年历年真题` : "高数题库 · 年份页";
    return () => { document.title = previousTitle; };
  }, [validYear, year]);

  const allIds = useMemo(() => questionIdsOf(groups), [groups]);
  const selected = useMemo(() => new Set(selectedIds), [selectedIds]);
  const total = allIds.length;
  const allSelected = total > 0 && selectedIds.length === total;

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
          正在读取 {validYear ? `${year} 年` : ""} 真题…
        </div>
      </div>
    );
  }

  return (
    <div className="container-narrow practice-page exam-year-page" data-exam-year={year || ""}>
      <div className="exam-year-topbar">
        <Link className="exam-year-back" to="/practice/start?mode=exam">
          <span aria-hidden="true">‹</span>
          返回年份列表
        </Link>
        <span className="dim xs">{total} 道题 · {groups.length} 个卷别</span>
      </div>

      <header className="exam-year-hero">
        <div className="label">历年真题</div>
        <h1 className="h1">{validYear ? `${year} 年` : "年份无效"}</h1>
        <p className="dim">
          {validYear
            ? "本页按卷别列出该年全部题目，可逐题勾选或一次练完整年。"
            : err}
        </p>
      </header>

      {!err && groups.length > 0 && (
        <>
          <div className="exam-year-toolbar" role="group" aria-label="整年练习操作">
            <button
              type="button"
              className={`btn btn-sm${allSelected ? " btn-primary" : ""}`}
              aria-pressed={allSelected}
              onClick={() => setSelectedIds(allSelected ? [] : allIds)}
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

          <div className="exam-year-groups">
            {groups.map((group) => (
              <section
                className="exam-year-group"
                key={`${group.year}-${group.paper}`}
                data-paper={group.paper}
              >
                <div className="exam-year-group-head">
                  <div>
                    <h2>{group.paper}</h2>
                    {group.exam_type && (
                      <span className="dim xs">考研数学 {group.exam_type}</span>
                    )}
                  </div>
                  <span className="tag">{group.count} 题</span>
                </div>
                <div className="exam-year-question-list">
                  {group.items.map((item, index) => {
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
                          aria-label={`选择 ${year} 年 ${group.paper} 第 ${index + 1} 题`}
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
              </section>
            ))}
          </div>

          <div
            className="exam-year-toolbar exam-year-toolbar-bottom"
            role="group"
            aria-label="底部整年练习操作"
          >
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedIds(allIds)}
            >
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
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => startPractice(allIds, "本年全部")}
            >
              本年全部练习
            </button>
          </div>
        </>
      )}

      {err && (
        <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>
          {err}
          <Link
            className="btn btn-sm"
            to="/practice/start?mode=exam"
            style={{ marginLeft: 10 }}
          >
            返回年份列表
          </Link>
        </div>
      )}
    </div>
  );
}
