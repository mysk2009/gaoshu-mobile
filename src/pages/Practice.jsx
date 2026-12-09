import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import * as api from "../lib/api";
import { useApp } from "../App";
import {
  getPractice, setPractice, getLlm, getAdminToken, subscribeAdmin,
  getStudentQbankSettings, setQbankLastUpdateAt,
  hasQbankPromptedSet, addQbankPromptedSet,
} from "../lib/store";
import { submitToTeacher } from "../lib/qbankSubmit";
import Formula from "../components/Formula";
import Solution from "../components/Solution";
import AiPanel from "../components/AiPanel";
import AnimatedNumber from "../components/AnimatedNumber";
import DifficultyBar from "../components/DifficultyBar";
import ExportDialog from "../components/ExportDialog";
import AuthExpiredNotice from "../components/AuthExpiredNotice";
import QuestionImages from "../components/QuestionImages";
import FavoriteButton from "../components/FavoriteButton";
import Modal from "../components/Modal";
import Scratchpad from "../components/Scratchpad";
import AutoDismissStatus from "../components/AutoDismissStatus";
import { formatSource } from "../lib/source";
import {
  choiceOptions, isChoiceType, isCorrectChoice, isOptionSelected,
} from "../lib/options";
import { playForTarget } from "../lib/sound";

const MAX_PRACTICE_QUESTIONS = 60;
const PRACTICE_LIMIT_NOTICE = "题数最多 60 道，已自动改为 60 道";
const SIZES = [8, 10, 15, 20, 30, 60];
const ERRORS = ["不会", "算错", "看错题", "没时间"];
const TYPE_LABEL = {
  single: "选择题",
  judge: "判断题",
  truefalse: "判断题",
  blank: "填空题",
  calc: "计算题",
  proof: "证明题",
};
const PLAN_FILTERS = {
  "基础薄弱": { levels: [0, 1, 2], easyFirst: true },
  "预习": { levels: [0, 1], easyFirst: true },
  "考研": { sourceKw: "考研" },
  "期末考": { sourceKw: "习题" },
  "补考": { levels: [0, 1, 2] },
  "竞赛": { sourceKw: "竞赛" },
};
const TYPE_FILTERS = [
  ["single", "单选"],
  ["blank", "填空"],
  ["calc", "计算"],
  ["proof", "证明"],
];
const LEVEL_FILTERS = [0, 1, 2, 3, 4, 5];
const SOURCE_FILTERS = ["考研", "竞赛", "习题"];
const PRACTICE_CLOCK_KEY = "gs_practice_clock";
const IDLE_PAUSE_MS = 2 * 60 * 1000;
const formatReason = (value) => {
  const chars = Array.from(String(value || ""));
  return chars.length > 60 ? `${chars.slice(0, 60).join("")}…` : chars.join("");
};
const practiceSetId = (ids) => (Array.isArray(ids) ? ids.map(String).join("|") : "");

const readPracticeClock = (key, questionId) => {
  try {
    const saved = JSON.parse(localStorage.getItem(PRACTICE_CLOCK_KEY) || "null");
    if (!saved || saved.key !== key) return { practiceMs: 0, questionMs: 0 };
    return {
      practiceMs: Math.max(0, Number(saved.activeMs) || 0),
      questionMs: saved.questionId === questionId
        ? Math.max(0, Number(saved.questionMs) || 0)
        : 0,
    };
  } catch (e) {
    return { practiceMs: 0, questionMs: 0 };
  }
};

const livePracticeClock = (clock, now = Date.now()) => {
  const stopAt = Math.min(now, clock.lastActivityAt + IDLE_PAUSE_MS);
  const elapsedSince = (startedAt) => (
    startedAt == null ? 0 : Math.max(0, stopAt - startedAt)
  );
  return {
    practiceMs: clock.practiceMs + elapsedSince(clock.practiceSince),
    questionMs: clock.questionMs + elapsedSince(clock.questionSince),
  };
};

const persistPracticeClock = (clock, snapshot) => {
  if (!clock.practiceKey) return;
  try {
    localStorage.setItem(PRACTICE_CLOCK_KEY, JSON.stringify({
      key: clock.practiceKey,
      activeMs: Math.round(snapshot.practiceMs),
      questionId: clock.questionId,
      questionMs: Math.round(snapshot.questionMs),
    }));
  } catch (e) { /* 忽略本地存储异常 */ }
};

const examPreview = (value) => {
  const text = String(value || "")
    .replace(/\$+/g, "")
    .replace(/\\[A-Za-z]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const chars = Array.from(text);
  return chars.length > 86 ? `${chars.slice(0, 86).join("")}…` : text;
};

const MOBILE_EXAM_BREAKPOINT = "(max-width: 767px)";

function useMobileExamLayout() {
  const [matches, setMatches] = useState(() => (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia(MOBILE_EXAM_BREAKPOINT).matches
  ));

  useEffect(() => {
    const query = window.matchMedia(MOBILE_EXAM_BREAKPOINT);
    const sync = () => setMatches(query.matches);
    sync();
    query.addEventListener?.("change", sync);
    return () => query.removeEventListener?.("change", sync);
  }, []);

  return matches;
}

function groupExamPapersByYear(papers) {
  const groups = new Map();
  papers.forEach((paper) => {
    const year = Number(paper.year);
    if (!Number.isFinite(year)) return;
    const current = groups.get(year) || {
      year,
      questionCount: 0,
      papers: [],
    };
    current.questionCount += Number(paper.question_count) || 0;
    current.papers.push(paper);
    groups.set(year, current);
  });
  return [...groups.values()].sort((left, right) => right.year - left.year);
}

function MobileExamYearBrowser() {
  const [papers, setPapers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [olderOpen, setOlderOpen] = useState(false);

  useEffect(() => {
    let alive = true;
    api.examPapers()
      .then((data) => {
        if (!alive) return;
        setPapers(data.items || []);
        setErr("");
      })
      .catch((error) => {
        if (alive) setErr(error.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, []);

  const yearGroups = useMemo(() => groupExamPapersByYear(papers), [papers]);
  const recentYears = yearGroups.slice(0, 4);
  const olderYears = yearGroups.slice(4);
  const olderPaperCount = Math.max(0, papers.length - recentYears.length);

  if (loading) {
    return <div className="notice exam-paper-loading">正在整理历年真题年份…</div>;
  }
  if (err && !papers.length) {
    return (
      <div className="notice exam-paper-loading" style={{ borderLeftColor: "var(--bad)" }}>
        {err}
      </div>
    );
  }

  const renderYearCard = (group) => (
    <Link
      key={group.year}
      to={`/exam/${group.year}`}
      className="mobile-exam-year-card"
      data-exam-year={group.year}
      aria-label={`${group.year} 年，共 ${group.questionCount} 题，${group.papers.length} 个卷别`}
    >
      <span className="mobile-exam-year-number">
        <strong>{group.year}</strong>
        <span>年</span>
      </span>
      <span className="mobile-exam-year-stats">
        <span><b>{group.questionCount}</b> 道题</span>
        <span><b>{group.papers.length}</b> 个卷别</span>
      </span>
      <span className="mobile-exam-year-arrow" aria-hidden="true">›</span>
    </Link>
  );

  return (
    <section className="mobile-exam-year-browser" aria-label="历年真题年份">
      <div className="notice exam-paper-summary">
        共 {papers.length} 套、{" "}
        {papers.reduce((sum, paper) => sum + (Number(paper.question_count) || 0), 0)} 道
        有年份标注的真题。默认显示最近 4 年，点年份查看该年全部题目。
      </div>
      <div className="mobile-exam-year-list">
        {recentYears.map(renderYearCard)}
      </div>
      {olderYears.length > 0 && (
        <>
          <button
            type="button"
            className="mobile-exam-older-toggle"
            aria-expanded={olderOpen}
            aria-controls="mobile-exam-older-years"
            onClick={() => setOlderOpen((open) => !open)}
          >
            <span>{olderOpen ? "收起更早年份" : `展开更早年份（${olderPaperCount} 年）`}</span>
            <span aria-hidden="true">{olderOpen ? "▲" : "▼"}</span>
          </button>
          <div
            id="mobile-exam-older-years"
            className="mobile-exam-year-list mobile-exam-older-years"
            hidden={!olderOpen}
            data-open={olderOpen ? "true" : "false"}
          >
            {olderYears.map(renderYearCard)}
          </div>
        </>
      )}
      {err && (
        <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>{err}</div>
      )}
    </section>
  );
}

function ExamPaperBrowser({ userId, onStartPaper, onExportPaper }) {
  const [papers, setPapers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState("");
  const [activePaper, setActivePaper] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailBusy, setDetailBusy] = useState(false);
  const [selectedIds, setSelectedIds] = useState([]);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    api.examPapers()
      .then((data) => {
        if (!alive) return;
        setPapers(data.items || []);
        setErr("");
      })
      .catch((error) => {
        if (alive) setErr(error.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => { alive = false; };
  }, []);

  const openPaper = async (paper) => {
    setActivePaper(paper);
    setDetail(null);
    setSelectedIds([]);
    setDetailBusy(true);
    setErr("");
    try {
      const data = await api.examPaperQuestions(paper.year, paper.paper);
      setDetail(data);
      setSelectedIds((data.items || []).map((item) => item.id));
    } catch (error) {
      setErr(error.message);
    } finally {
      setDetailBusy(false);
    }
  };

  const startIds = (ids, source) => {
    if (!Array.isArray(ids) || ids.length === 0) return;
    onStartPaper(ids, source || `${activePaper?.year || ""} 年真题`);
  };

  if (loading) {
    return <div className="notice exam-paper-loading">正在读取历年真题套卷…</div>;
  }
  if (err && !papers.length) {
    return (
      <div className="notice exam-paper-loading" style={{ borderLeftColor: "var(--bad)" }}>
        {err}
      </div>
    );
  }

  const questionTotal = papers.reduce((sum, item) => sum + item.question_count, 0);
  return (
    <section className="exam-paper-browser" aria-label="历年真题套卷">
      <div className="notice exam-paper-summary">
        共 {papers.length} 套、{questionTotal} 道有年份标注的真题。按年份倒序排列，点一套即可勾题。
      </div>
      <div className="exam-paper-list">
        {papers.map((paper) => {
          const active = activePaper?.year === paper.year &&
            activePaper?.paper === paper.paper;
          return (
            <button
              key={`${paper.year}-${paper.paper}`}
              type="button"
              onClick={() => openPaper(paper)}
              className={`exam-paper-button${active ? " is-active" : ""}`}
              aria-pressed={active}
            >
              <span className="exam-paper-title">
                <strong>{paper.year} 年</strong>
                <span>{paper.paper}</span>
              </span>
              <span className="dim sm exam-paper-count">{paper.question_count} 题</span>
            </button>
          );
        })}
      </div>

      {activePaper && (
        <div className="exam-paper-detail">
          <div className="exam-paper-detail-head">
            <div>
              <div className="label">已打开</div>
              <h2>{activePaper.year} 年 · {activePaper.paper}</h2>
            </div>
            <span className="tag">{detail?.count ?? activePaper.question_count} 道</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedIds((detail?.items || []).map((item) => item.id))}
            >
              全选
            </button>
            <button
              type="button"
              className="btn btn-sm btn-quiet"
              onClick={() => setSelectedIds([])}
            >
              全不选
            </button>
          </div>

          {detailBusy && <div className="notice">正在取这套题…</div>}
          {detail && (
            <>
              <div className="exam-question-list">
                {detail.items.map((item, index) => {
                  const checked = selectedIds.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`exam-question-row${checked ? " is-checked" : ""}`}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => setSelectedIds((current) => current.includes(item.id)
                          ? current.filter((id) => id !== item.id)
                          : [...current, item.id])}
                      />
                      <span className="exam-question-copy">
                        <span className="exam-question-meta">
                          <strong className="num">第 {index + 1} 题</strong>
                          <span className="tag">{TYPE_LABEL[item.type] || item.type || "题目"}</span>
                          <span className="tag">L{item.level}</span>
                          <span className="dim xs">{item.kp_main || "未分类知识点"}</span>
                          <span className="dim xs num">{item.id}</span>
                        </span>
                        <span className="exam-question-stem">{examPreview(item.stem)}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <div className="exam-paper-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={selectedIds.length === 0}
                  onClick={() => startIds(
                    detail.items.filter((item) => selectedIds.includes(item.id)).map((item) => item.id),
                    `${activePaper.year} 年 · ${activePaper.paper}（选中 ${selectedIds.length} 道）`,
                  )}
                >
                  练习选中的 {selectedIds.length} 道
                </button>
                <button
                  type="button"
                  className="btn"
                  onClick={() => startIds(
                    detail.items.map((item) => item.id),
                    `${activePaper.year} 年 · ${activePaper.paper}（整套）`,
                  )}
                >
                  整套练习
                </button>
                <button
                  type="button"
                  className="btn btn-quiet"
                  onClick={() => onExportPaper(
                    detail.items.map((item) => item.id),
                    `${activePaper.year} 年 · ${activePaper.paper}`,
                    userId,
                  )}
                >
                  导出这套
                </button>
              </div>
            </>
          )}
          {err && (
            <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>{err}</div>
          )}
        </div>
      )}
    </section>
  );
}

function AiPaperComposer({ userId, onStartPaper, onExportPaper }) {
  const llm = getLlm();
  const [request, setRequest] = useState("");
  const [timeBudget, setTimeBudget] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [result, setResult] = useState(null);

  const run = async () => {
    if (!request.trim()) {
      setErr("先写一句组卷要求");
      return;
    }
    if (!llm.key) {
      setErr("请先在设置里配置 AI Key；组卷会真实调用模型");
      return;
    }
    setBusy(true);
    setErr("");
    setResult(null);
    try {
      const budget = timeBudget === "" ? null : Math.max(0, Number(timeBudget) || 0);
      const data = await api.aiExamPaper(
        request.trim(),
        budget,
        llm.key,
        llm.base,
        llm.model,
      );
      setResult(data);
    } catch (error) {
      setErr(error.message);
    } finally {
      setBusy(false);
    }
  };

  const start = () => {
    const ids = (result?.items || []).map((item) => item.id);
    if (!ids.length) return;
    const why = Object.fromEntries(
      result.items.filter((item) => item.why).map((item) => [item.id, item.why]),
    );
    onStartPaper(ids, "AI 历年真题组卷", {
      why,
      notices: [
        result.reduction_message,
        `AI 选题理由：${result.selection_reason}`,
      ].filter(Boolean),
      aiMode: "ai",
    });
  };

  return (
    <section
      className="ai-exam-composer"
      aria-label="AI 自然语言组卷"
      data-ai-paper-result={result ? JSON.stringify({
        selected_count: result.selected_count,
        total_estimated_minutes: result.total_estimated_minutes,
        full_estimated_minutes: result.full_estimated_minutes,
        difficulty_sequence: result.difficulty_sequence,
        selection_reason: result.selection_reason,
        model_calls: result.model_calls,
        reduction_message: result.reduction_message,
      }) : ""}
    >
      <div className="ai-exam-heading">
        <div className="side-title">AI 自然语言组卷</div>
        <span className="dim xs">真实调用当前 AI Key</span>
      </div>
      <textarea
        className="textarea"
        rows={4}
        value={request}
        placeholder="例：把 24 年和 25 年的考研真题加竞赛题，按从易到难排，保证 3 小时内做完"
        onChange={(event) => setRequest(event.target.value)}
      />
      <div className="ai-exam-budget">
        <label className="sm" htmlFor="ai-paper-budget">时间预算</label>
        <input
          id="ai-paper-budget"
          className="input"
          type="number"
          min={0}
          max={1440}
          inputMode="numeric"
          value={timeBudget}
          placeholder="分钟，可留空"
          onChange={(event) => setTimeBudget(event.target.value)}
        />
      </div>
      {!llm.key && (
        <div className="notice">
          需要先在 <Link to="/settings" style={{ color: "var(--accent)" }}>设置</Link> 填 AI Key。
        </div>
      )}
      {err && (
        <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>{err}</div>
      )}
      <button
        type="button"
        className="btn btn-primary ai-exam-run"
        disabled={busy || !request.trim()}
        onClick={run}
      >
        {busy ? "AI 正在解析并选题…" : "让 AI 组卷"}
      </button>

      {result && (
        <div className="ai-exam-result">
          <div className="ai-exam-tags">
            <span className="tag">返回 {result.selected_count} 道</span>
            <span className="tag">预计 {result.total_estimated_minutes} 分钟</span>
            <span className="tag">模型调用 {result.model_calls} 次</span>
          </div>
          {result.criteria && (
            <div className="dim xs ai-exam-criteria">
              年份：{result.criteria.years?.length ? result.criteria.years.join("、") : "不限"}
              {" · "}
              来源：{result.criteria.sources?.length ? result.criteria.sources.join("、") : "不限"}
              {" · "}
              题型：{result.criteria.types?.length
                ? result.criteria.types.map((type) => TYPE_LABEL[type] || type).join("、")
                : "不限"}
              {" · "}
              排序：{{ easy_to_hard: "从易到难", hard_to_easy: "从难到易" }[
                result.criteria.difficulty_order
              ] || "按模型选题顺序"}
              {" · "}
              预算：{result.criteria.time_budget_minutes == null
                ? "不限"
                : `${result.criteria.time_budget_minutes} 分钟`}
              {" · "}
              题量：{result.criteria.requested_count} 道
            </div>
          )}
          {result.reduction_message && (
            <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>
              {result.reduction_message}
            </div>
          )}
          <div className="notice ai-exam-reason">
            <strong>AI 挑选理由：</strong>
            {result.selection_reason}
          </div>
          {result.difficulty_sequence?.length > 0 && (
            <div className="dim sm ai-exam-difficulty">
              难度序列：{result.difficulty_sequence.map((level) => `L${level}`).join(" → ")}
            </div>
          )}
          <div className="ai-exam-items">
            {result.items.map((item, index) => (
              <div className="ai-exam-item" key={item.id}>
                <div className="exam-question-meta">
                  <strong className="num">{index + 1}</strong>
                  <span className="tag">{TYPE_LABEL[item.type] || item.type}</span>
                  <span className="tag">L{item.level}</span>
                  <span className="dim xs">{item.exam_year} · {item.exam_org}</span>
                  <span className="dim xs">约 {item.estimated_minutes} 分钟</span>
                </div>
                <div className="sm ai-exam-preview">{examPreview(item.stem)}</div>
                {item.why && <div className="dim xs">AI 理由：{item.why}</div>}
              </div>
            ))}
          </div>
          <div className="exam-paper-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!result.items?.length}
              onClick={start}
            >
              开始练习
            </button>
            <button
              type="button"
              className="btn"
              disabled={!result.items?.length}
              onClick={() => onExportPaper(
                result.items.map((item) => item.id),
                "AI 历年真题组卷",
                userId,
              )}
            >
              导出
            </button>
          </div>
        </div>
      )}
    </section>
  );
}

function Setup() {
  const { user, authExpired, toast } = useApp();
  const nav = useNavigate();
  const location = useLocation();
  const mobileExamLayout = useMobileExamLayout();
  const [n, setN] = useState(8);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [errExpired, setErrExpired] = useState(false);
  const [mode, setMode] = useState(() => (
    new URLSearchParams(location.search || "").get("mode") === "exam"
      ? "exam"
      : "profile"
  ));
  const [plan, setPlan] = useState("");
  const [custom, setCustom] = useState("");
  const [exportDlg, setExportDlg] = useState(null);
  const [types, setTypes] = useState([]);
  const [levels, setLevels] = useState([]);
  const [sourceKw, setSourceKw] = useState("");
  const [easyFirst, setEasyFirst] = useState(false);
  const [filterOpen, setFilterOpen] = useState(false);
  const [modeHelp, setModeHelp] = useState(false);
  const saved = getPractice();
  const llm = getLlm();

  const startPaper = (ids, source, extra = {}) => {
    if (!Array.isArray(ids) || !ids.length) return;
    setPractice({
      ids,
      index: 0,
      source,
      why: extra.why || {},
      notices: extra.notices || [],
      aiMode: extra.aiMode || "",
    });
    nav(`/practice/${ids[0]}`);
  };

  const openPaperExport = (ids, title, userId) => {
    if (!Array.isArray(ids) || !ids.length) return;
    setExportDlg({ ids, title, userId });
  };

  const start = async () => {
    setErr(""); setErrExpired(false);
    const wantN = Number.parseInt(n, 10);
    if (!Number.isFinite(wantN) || wantN < 8 || wantN > MAX_PRACTICE_QUESTIONS) {
      setErr(`题数填 8 到 ${MAX_PRACTICE_QUESTIONS} 之间`);
      return;
    }
    if (mode === "plan" && !plan.trim()) {
      setErr("计划模式要先选用途");
      return;
    }
    if (mode === "custom" && !custom.trim()) {
      setErr("自定义模式要先写要求");
      return;
    }
    setBusy(true);
    const notices = [];
    try {
      const recommendTypes = mode === "custom" && !types.length
        ? TYPE_FILTERS.map(([key]) => key)
        : types;
      const r = await api.get("/api/recommend", {
        user_id: user ? user.user_id : undefined,
        n: wantN,
        types: recommendTypes.join(","),
        levels: levels.join(","),
        source_kw: sourceKw,
        order: easyFirst ? "asc" : "",
      });
      let ids = (r.practice || []).map((x) => x.id);
      let why = {};
      let whyMode = "rules";
      let aiMode = r.mode || "rules";
      let aiPickedCount = 0;
      (r.practice || []).forEach((item) => {
        if (item.reason) why[item.id] = item.reason;
      });
      if (ids.length === 0) {
        setErr("当前没有符合条件且可推荐的题：请调整筛选，或确认题库没有为空/下架");
        return;
      }
      if (r.shortfall) {
        const hasFilter = types.length || levels.length || sourceKw;
        notices.push(hasFilter
          ? `符合筛选条件的只有 ${r.available} 道，先按这些出。`
          : `题库当前只有 ${r.available} 道可练，先按这些出。`);
      }

      if (llm.key && r.candidates && r.candidates.length) {
        try {
          let summary = {};
          if (user) {
            try { const p = await api.profile(user.user_id); summary = p.summary || {}; } catch (e) { summary = {}; }
          }
          // 让 AI 挑满你要的道数（原来硬编码上限 8，导致「AI 挑 8 道 + 规则补 22 道」）
          const aiWant = Math.max(1, Math.min(wantN, 30));
          const ai = await api.post("/api/ai/recommend", {
            candidates: r.candidates,
            profile_summary: summary,
            want: aiWant,
            mode,
            plan: mode === "plan" ? plan.trim() : "",
            request: mode === "custom" ? custom.trim() : "",
          });
          if (!ai.fallback && (ai.picked || []).length) {
            const pickedIds = ai.picked.map((x) => x.id);
            ids = [...pickedIds, ...ids.filter((i) => !pickedIds.includes(i))].slice(0, wantN);
            whyMode = "ai";
            aiMode = ai.mode || "ai";
            aiPickedCount = pickedIds.length;
            ai.picked.forEach((x) => { why[x.id] = x.why; });
            const fill = Math.max(0, ids.length - pickedIds.length);
            notices.push(fill === 0
              ? `AI 按你的薄弱点挑满了 ${pickedIds.length} 道，每道都写了理由。`
              : `AI 挑了 ${pickedIds.length} 道，其余 ${fill} 道按掌握度补齐。`);
            if (mode === "profile" && user && Object.keys(why).length) {
              try {
                await api.savePracticeReasons(user.user_id,
                  Object.entries(why).map(([question_id, reason]) => ({ question_id, why: reason })));
              } catch (e) { /* 理由落库失败不阻断练习 */ }
            }
          } else {
            notices.push("AI 精选没成功，已退回规则排序。" + (ai.message ? ` ${ai.message}` : ""));
          }
        } catch (e) {
          notices.push("AI 精选没成功，已退回规则排序。");
        }
      }
      const typeById = new Map(
        (r.candidates || []).map((candidate) => [candidate.id, candidate.type]),
      );
      const levelById = new Map(
        (r.candidates || []).map((candidate) => [candidate.id, Number(candidate.level)]),
      );
      const typeOrder = { single: 0, blank: 1, calc: 2, proof: 3 };
      ids.sort((left, right) => (
        easyFirst
          ? (levelById.get(left) ?? 0) - (levelById.get(right) ?? 0)
          : (typeOrder[typeById.get(left)] ?? 9) -
            (typeOrder[typeById.get(right)] ?? 9)
      ));

      const filterParts = [];
      if (types.length) {
        filterParts.push(types
          .map((value) => ({ single: "单选", blank: "填空", calc: "计算", proof: "证明" }[value]))
          .filter(Boolean)
          .join("/"));
      }
      if (levels.length) filterParts.push(levels.map((value) => `L${value}`).join("/"));
      if (sourceKw && !(mode === "plan" && plan === sourceKw)) filterParts.push(sourceKw);
      const baseSource = mode === "plan"
        ? `计划练习单·${plan.trim()}`
        : mode === "custom"
          ? "自定义练习单"
          : "系统练习单";
      const source = filterParts.filter(Boolean).length
        ? `${baseSource}（${filterParts.filter(Boolean).join(" · ")}）`
        : baseSource;
      setPractice({
        ids,
        index: 0,
        source,
        why,
        whyMode,
        aiMode,
        aiPickedCount,
        notices,
      });
      nav(`/practice/${ids[0]}`);
    } catch (e) {
      setErr(e.message);
      setErrExpired(api.isAuthExpired(e));
    } finally { setBusy(false); }
  };

  const switchMode = (key) => {
    setMode(key);
    setTypes([]);
    setLevels([]);
    setSourceKw("");
    setEasyFirst(false);
    if (mobileExamLayout) {
      const params = new URLSearchParams(location.search || "");
      if (key === "exam") params.set("mode", "exam");
      else params.delete("mode");
      nav({
        pathname: "/practice/start",
        search: params.toString() ? `?${params.toString()}` : "",
      }, { replace: true });
    }
  };

  const choosePlan = (value) => {
    setPlan(value);
    const filters = PLAN_FILTERS[value] || {};
    setSourceKw(filters.sourceKw || "");
    setLevels(filters.levels || []);
    setEasyFirst(Boolean(filters.easyFirst));
  };

  return (
    <div className="container-narrow practice-page">
      <div className="hero-band">
        <div className="label">练习</div>
        <h1 className="h1" style={{ marginTop: 6 }}>今天练几道</h1>
      </div>

      <div className="rule" style={{ margin: "40px 0 32px" }} />

      <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 16 }}>
        <div className="side-title" style={{ margin: 0 }}>练习方式</div>
        <button
          type="button"
          aria-label="四种练习方式的说明"
          aria-expanded={modeHelp}
          onClick={() => setModeHelp((value) => !value)}
          style={{
            width: 24, height: 24, borderRadius: "50%",
            border: "1px solid var(--line-2)", background: "transparent",
            color: "var(--ink-3)", fontSize: 12, lineHeight: 1,
            cursor: "pointer", padding: 0,
          }}
        >?</button>
      </div>
      {modeHelp && (
        <div className="notice" style={{ marginTop: 12, lineHeight: 1.75 }}>
          <div><strong>档案模式</strong>：按你的掌握度和错题来排，先补薄弱知识点。</div>
          <div><strong>计划模式</strong>：按考研、期末考、补考等用途自动带上来源和难度范围。</div>
          <div><strong>自定义模式</strong>：用一句话写题型、难度和数量要求，AI 从候选里挑。</div>
          <div><strong>历年真题</strong>：按年份和卷别列套，可勾题、整套练习或导出。</div>
        </div>
      )}
      <div className="practice-mode-grid">
        {[
          ["profile", "档案模式"],
          ["plan", "计划模式"],
          ["custom", "自定义模式"],
          ["exam", "历年真题"],
        ].map(([key, label]) => (
          <button key={key} type="button" className={`chip ${mode === key ? "on" : ""}`}
            onClick={() => switchMode(key)}>
            {label}
          </button>
        ))}
      </div>

      {mode === "exam" && (
        <div className="exam-mode-layout">
          {mobileExamLayout ? (
            <MobileExamYearBrowser />
          ) : (
            <ExamPaperBrowser
              userId={user ? user.user_id : undefined}
              onStartPaper={startPaper}
              onExportPaper={openPaperExport}
            />
          )}
          <AiPaperComposer
            userId={user ? user.user_id : undefined}
            onStartPaper={startPaper}
            onExportPaper={openPaperExport}
          />
        </div>
      )}
      {mode !== "exam" && (
        <>
      {mode === "profile" && (
        <p className="dim" style={{ marginTop: 14 }}>
          系统会先补你掌握度低的点，再按难度窗口挑；不够就按题库现有的给你，不会凑重复题。
        </p>
      )}
      {mode === "plan" && (
        <div style={{ marginTop: 14 }}>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            {Object.keys(PLAN_FILTERS).map((item) => (
              <button key={item} type="button" className={`chip ${plan === item ? "on" : ""}`}
                onClick={() => choosePlan(item)}>
                {item}
              </button>
            ))}
          </div>
          <input className="input" style={{ marginTop: 10 }} value={plan}
            placeholder="或自己写用途" onChange={(event) => setPlan(event.target.value)} />
        </div>
      )}
      {mode === "custom" && (
        <textarea className="textarea" rows={3} style={{ marginTop: 14 }} value={custom}
          placeholder="例：多出证明题，难度中等偏上，20 分钟能做完，避开我最近做过的"
          onChange={(event) => setCustom(event.target.value)} />
      )}

      <div className="side-title">题数</div>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 10 }}>
        <span className="dim sm">自己输</span>
        <input
          className="input"
          type="number"
          inputMode="numeric"
          min={8}
          max={MAX_PRACTICE_QUESTIONS}
          value={n}
          style={{ width: 92, height: 38, flex: "0 0 92px", textAlign: "center" }}
          onChange={(event) => {
            const raw = event.target.value;
            if (raw === "") { setN(""); return; }
            const value = Number.parseInt(raw, 10);
            if (Number.isFinite(value) && value > MAX_PRACTICE_QUESTIONS) {
              setN(MAX_PRACTICE_QUESTIONS);
              setErr(PRACTICE_LIMIT_NOTICE);
              return;
            }
            setN(Number.isFinite(value) ? Math.max(1, value) : "");
          }}
          onBlur={() => {
            const value = Number.parseInt(n, 10);
            if (Number.isFinite(value) && value > MAX_PRACTICE_QUESTIONS) {
              setN(MAX_PRACTICE_QUESTIONS);
              setErr(PRACTICE_LIMIT_NOTICE);
              return;
            }
            setN(Number.isFinite(value) ? Math.max(8, value) : 8);
          }}
        />
        <span className="dim sm">道（8–60）</span>
      </div>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
        {SIZES.map((s) => (
          <button key={s} type="button" className={`chip ${Number(n) === s ? "on" : ""}`}
            style={{ padding: "0 16px" }} onClick={() => setN(s)}>
            {s} 道
          </button>
        ))}
      </div>

      <div style={{ marginTop: 26 }}>
        <button type="button" className="btn btn-sm btn-quiet"
          onClick={() => setFilterOpen((value) => !value)}>
          筛选{types.length || levels.length || sourceKw || easyFirst
            ? `（已选 ${types.length + levels.length + (sourceKw ? 1 : 0) + (easyFirst ? 1 : 0)} 项）`
            : "（可选）"} {filterOpen ? "▲" : "▼"}
        </button>
        {filterOpen && (
          <div className="practice-filter-grid" style={{ marginTop: 14, display: "grid", gap: 14 }}>
            <div>
              <div className="dim xs" style={{ marginBottom: 6 }}>题型</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {TYPE_FILTERS.map(([key, label]) => (
                  <button key={key} type="button" className={`chip ${types.includes(key) ? "on" : ""}`}
                    onClick={() => setTypes((current) => current.includes(key)
                      ? current.filter((value) => value !== key)
                      : [...current, key])}>
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="dim xs" style={{ marginBottom: 6 }}>难度</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {LEVEL_FILTERS.map((level) => (
                  <button key={level} type="button" className={`chip ${levels.includes(level) ? "on" : ""}`}
                    onClick={() => setLevels((current) => current.includes(level)
                      ? current.filter((value) => value !== level)
                      : [...current, level])}>
                    L{level}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <div className="dim xs" style={{ marginBottom: 6 }}>来源</div>
              <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                {SOURCE_FILTERS.map((keyword) => (
                  <button key={keyword} type="button" className={`chip ${sourceKw === keyword ? "on" : ""}`}
                    onClick={() => setSourceKw((value) => value === keyword ? "" : keyword)}>
                    {keyword}
                  </button>
                ))}
              </div>
            </div>
            <div>
              <button type="button" className={`chip ${easyFirst ? "on" : ""}`}
                onClick={() => setEasyFirst((value) => !value)}>
                由易到难排列
              </button>
            </div>
          </div>
        )}
      </div>

      {saved && saved.ids && saved.ids.length > 0 && (
        <div className="notice" style={{ marginTop: 32, display: "flex", alignItems: "baseline", gap: 8, flexWrap: "wrap" }}>
          {saved.done ? (
            <>
              <span>上次的练习单已经做完了（{saved.ids.length} 道 · {saved.source || "练习单"}）</span>
              <button type="button" className="btn btn-sm btn-quiet"
                onClick={() => { setPractice({ ...saved, index: 0, done: false }); nav(`/practice/${saved.ids[0]}`); }}>
                再做一遍
              </button>
            </>
          ) : (
            <>
              <span>上次的练习单还没做完（{saved.ids.length} 道 · 第 {(saved.index || 0) + 1} 道 · {saved.source || "练习单"}）</span>
              <button type="button" className="btn btn-sm btn-quiet"
                onClick={() => nav(`/practice/${saved.ids[Math.min(saved.index || 0, saved.ids.length - 1)]}`)}>
                接着做
              </button>
            </>
          )}
        </div>
      )}

      {err && (
        <div className="notice" style={{ marginTop: 24, borderLeftColor: "var(--bad)" }}>
          {err}
          {(errExpired || authExpired) ? (
            <Link to="/login" className="btn btn-sm" style={{ marginLeft: 10 }}>去登录</Link>
          ) : err !== PRACTICE_LIMIT_NOTICE && (
            <button type="button" className="btn btn-sm" style={{ marginLeft: 10 }} onClick={start}>重试</button>
          )}
        </div>
      )}
      {!user && (
        <div className="notice" style={{ marginTop: 24 }}>
          还没登录：能做题、能看解析，但作答不会记进档案。<Link to="/login" style={{ color: "var(--accent)" }}>登录或注册</Link>
        </div>
      )}

      <div className="practice-setup-actions" style={{ display: "flex", gap: 10, marginTop: 40, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary btn-lg mobile-row-action" onClick={start} disabled={busy}>
          {busy ? "正在排…" : n ? `开始 ${n} 道` : "开始"}
        </button>
        <Link className="btn btn-lg" to="/bank">回题库自己勾</Link>
        <Link className="btn btn-lg btn-quiet" to="/diagnostic">先做诊断卷（12 道）</Link>
      </div>
        </>
      )}
      {exportDlg && (
        <ExportDialog
          ids={exportDlg.ids}
          userId={exportDlg.userId}
          title={exportDlg.title || "导出真题"}
          onClose={() => setExportDlg(null)}
          defaultMode="paper"
        />
      )}
    </div>
  );
}

function Question({ id }) {
  const { user, authExpired, toast } = useApp();
  const nav = useNavigate();
  const location = useLocation();
  // 从题库点进来时，退出应该回题库，不是回练习单
  const fromBank = location.state?.from === "bank";
  const [q, setQ] = useState(null);
  const [err, setErr] = useState("");
  const [errExpired, setErrExpired] = useState(false);
  const [phase, setPhase] = useState("answer"); // answer | judged
  const [selIndex, setSelIndex] = useState(null);
  const [choiceOrigin, setChoiceOrigin] = useState({ index: -1, x: 0, y: 0 });
  const [sawSolution, setSawSolution] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [result, setResult] = useState("");
  const [errorType, setErrorType] = useState("");
  const [needError, setNeedError] = useState(false);
  const [saving, setSaving] = useState(false);
  const [decided, setDecided] = useState(false);
  const [saveErr, setSaveErr] = useState("");
  const [saveExpired, setSaveExpired] = useState(false);
  const [adminToken, setAdminTokenState] = useState(getAdminToken());
  const [editorBusy, setEditorBusy] = useState(false);
  const [qbankPrompt, setQbankPrompt] = useState(null);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [qbankSubmitting, setQbankSubmitting] = useState(false);
  const pageRef = useRef(null);
  const bottomActionsRef = useRef(null);
  const clockRef = useRef({
    practiceKey: "",
    questionId: "",
    practiceMs: 0,
    questionMs: 0,
    practiceSince: null,
    questionSince: null,
    lastActivityAt: Date.now(),
    status: "paused",
  });
  const attemptSecondsRef = useRef(0);
  const attemptRef = useRef(null);      // 待提交的意图（失败重试用，别把“做对了”重试成“做错了”）
  const attemptIdRef = useRef(null);    // 落库后的 attempt id，用于补记 viewed_solution
  const viewedSent = useRef(false);
  const decidedRef = useRef(false);
  const writtenRef = useRef(false);
  const isEditor = !!adminToken || user?.role === "teacher";

  useEffect(() => subscribeAdmin(() => setAdminTokenState(getAdminToken())), []);

  const session = useMemo(() => {
    const s = getPractice();
    if (s && s.ids && s.ids.includes(id)) return s;
    return { ids: [id], index: 0, source: "单题" };
  }, [id]);

  const idx = Math.max(0, session.ids.indexOf(id));
  const total = session.ids.length;

  useLayoutEffect(() => {
    const page = pageRef.current;
    const actions = bottomActionsRef.current;
    if (phase !== "judged" || !page || !actions) {
      page?.style.removeProperty("--practice-fixed-actions-height");
      return undefined;
    }

    const syncHeight = () => {
      const height = Math.ceil(actions.getBoundingClientRect().height);
      page.style.setProperty("--practice-fixed-actions-height", `${height}px`);
    };

    syncHeight();
    const observer = typeof ResizeObserver === "function"
      ? new ResizeObserver(syncHeight)
      : null;
    observer?.observe(actions);
    window.addEventListener("resize", syncHeight);
    window.visualViewport?.addEventListener("resize", syncHeight);

    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", syncHeight);
      window.visualViewport?.removeEventListener("resize", syncHeight);
      page.style.removeProperty("--practice-fixed-actions-height");
    };
  }, [phase, result, total, idx]);

  const reqSeq = useRef(0);

  const load = useCallback(() => {
    const mySeq = ++reqSeq.current;
    setErr(""); setErrExpired(false);
    setQ(null);
    setPhase("answer"); setSelIndex(null); setChoiceOrigin({ index: -1, x: 0, y: 0 });
    setSawSolution(false);
    setFeedback(""); setResult(""); setErrorType(""); setNeedError(false); setDecided(false);
    setSaveErr("");
    setQbankPrompt(null); setQbankSubmitting(false);
    attemptRef.current = null; attemptIdRef.current = null; viewedSent.current = false;
    decidedRef.current = false;
    writtenRef.current = false;
    api.question(id, api.editorHeaders(adminToken, user?.token))
      .then((data) => { if (mySeq === reqSeq.current) setQ(data); })
      .catch((e) => {
        if (mySeq === reqSeq.current) {
          setErr(e.message);
          setErrExpired(api.isAuthExpired(e));
        }
      });
  }, [id]);

  useEffect(() => { load(); }, [load]);

  const editorHeaders = () => api.editorHeaders(adminToken, user?.token);

  const offlineThis = async () => {
    setEditorBusy(true);
    try {
      await api.offlineQuestion(q.id, editorHeaders());
      setQ((cur) => ({ ...cur, proof_state: "offline" }));
      toast("已下架：学生看不到，可在管理端恢复");
    } catch (e) {
      toast(e.message);
    } finally {
      setEditorBusy(false);
    }
  };

  const deleteThis = async () => {
    if (!window.confirm("删除后学生看不到，可在管理端恢复。确定删除本题吗？")) return;
    setEditorBusy(true);
    try {
      const r = await api.softDeleteQuestion(q.id, editorHeaders());
      setQ(r.question || { ...q, deleted_at: new Date().toISOString() });
      toast("已删除，可在管理端恢复");
    } catch (e) {
      toast(e.message);
    } finally {
      setEditorBusy(false);
    }
  };

  const undeleteThis = async () => {
    setEditorBusy(true);
    try {
      const r = await api.undeleteQuestion(q.id, editorHeaders());
      setQ(r.question || { ...q, deleted_at: null });
      toast("已恢复");
    } catch (e) {
      toast(e.message);
    } finally {
      setEditorBusy(false);
    }
  };

  useEffect(() => {
    const s = getPractice();
    if (s && id === s.ids?.[0] && (s.notices || []).length && !s.noticesSeen) {
      setPractice({ ...s, noticesSeen: true });
    }
  }, [id]);

  const playFeedback = (type, target) => playForTarget(target, type);

  const freezeAttemptClock = useCallback(() => {
    const clock = clockRef.current;
    const now = Date.now();
    const snapshot = livePracticeClock(clock, now);
    clock.practiceMs = snapshot.practiceMs;
    clock.questionMs = snapshot.questionMs;
    clock.practiceSince = null;
    clock.questionSince = null;
    clock.status = "submitted";
    attemptSecondsRef.current = Math.max(0, Math.round(snapshot.questionMs / 1000));
    setElapsedSec(Math.floor(snapshot.practiceMs / 1000));
    persistPracticeClock(clock, snapshot);
    return attemptSecondsRef.current;
  }, []);

  const submit = () => {
    if (!q) return;
    freezeAttemptClock();
    setPhase("judged");
  };

  const chooseChoice = (index, event) => {
    if (!q || decidedRef.current || saving || result) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const hasPointer = Number.isFinite(event.clientX) && Number.isFinite(event.clientY)
      && (event.clientX !== 0 || event.clientY !== 0);
    setChoiceOrigin({
      index,
      x: hasPointer ? event.clientX - rect.left : rect.width / 2,
      y: hasPointer ? event.clientY - rect.top : rect.height / 2,
    });
    freezeAttemptClock();
    setSelIndex(index);
    setPhase("judged");
    decidedRef.current = true;
    setDecided(true);
    const correct = isCorrectChoice(q, index);
    setFeedback(correct ? "right" : "wrong");
    playFeedback(correct ? "correct" : "wrong", event.currentTarget);
    if (correct) {
      record("right", "none");
    } else {
      setNeedError(true);
    }
  };

  const persistAttempt = async (res, etype) => {
    if (!user) { setResult(res); setErrorType(etype); return; }
    attemptRef.current = { res, etype };
    setSaving(true); setSaveErr(""); setSaveExpired(false);
    try {
      const r = await api.submitAttempt({
        user_id: user.user_id,
        question_id: q.id,
        result: res,
        error_type: etype || "none",
        seconds: attemptSecondsRef.current,
        viewed_solution: sawSolution,
      });
      setResult(res); setErrorType(etype);
      if (r && r.attempt_id) attemptIdRef.current = r.attempt_id;
      setPractice({
        ...session,
        results: {
          ...(session.results || {}),
          [q.id]: res,
        },
      });
    } catch (e) {
      setSaveErr(e.message);
      setSaveExpired(api.isAuthExpired(e));
    } finally { setSaving(false); }
  };

  const record = (res, etype) => {
    if (writtenRef.current) return;
    writtenRef.current = true;
    decidedRef.current = true;
    setDecided(true);
    return persistAttempt(res, etype);
  };

  const pickRight = (event) => {
    if (decidedRef.current || result) return;
    setFeedback("right");
    playFeedback("correct", event.currentTarget);
    record("right", "none");
  };
  const pickWrong = (event) => {
    if (decidedRef.current || result) return;
    setFeedback("wrong");
    playFeedback("wrong", event.currentTarget);
    if (!errorType) {
      // 先锁死判定：点了「做错了」就不能再点「做对了」改判，只允许补选错因
      decidedRef.current = true;
      setDecided(true);
      setNeedError(true);
      return;
    }
    record("wrong", errorType);
  };
  const pickError = (error, event) => {
    if (writtenRef.current || result) return;
    setErrorType(error);
    playFeedback("chip", event.currentTarget);
    record("wrong", error);
  };

  const next = () => {
    const i = session.ids.indexOf(id);
    const latest = getPractice();
    const active = latest?.ids?.join("|") === session.ids.join("|") ? latest : session;
    if (i < session.ids.length - 1) {
      const nextId = session.ids[i + 1];
      setPractice({ ...active, index: i + 1, done: false });
      nav(`/practice/${nextId}`);
    } else {
      setPractice({ ...active, index: i, done: true });
      try {
        localStorage.setItem("gs_practice_last_duration", String(elapsedSec));
      } catch (e) { /* 忽略 */ }
      nav("/practice/__done");
    }
  };

  const practiceIdKey = (session?.ids || []).join("|");

  useEffect(() => {
    if (!practiceIdKey) return undefined;
    const clock = clockRef.current;
    const saved = readPracticeClock(practiceIdKey, id);
    const now = Date.now();
    const isVisible = document.visibilityState !== "hidden";
    clock.practiceKey = practiceIdKey;
    clock.questionId = id;
    clock.practiceMs = saved.practiceMs;
    clock.questionMs = saved.questionMs;
    clock.practiceSince = isVisible ? now : null;
    clock.questionSince = isVisible ? now : null;
    clock.lastActivityAt = now;
    clock.status = isVisible ? "running" : "hidden";
    attemptSecondsRef.current = 0;

    const publish = (snapshot = livePracticeClock(clock)) => {
      setElapsedSec(Math.max(0, Math.floor(snapshot.practiceMs / 1000)));
      persistPracticeClock(clock, snapshot);
    };

    const pause = (status, at = Date.now(), updateView = true) => {
      const snapshot = livePracticeClock(clock, at);
      clock.practiceMs = snapshot.practiceMs;
      clock.questionMs = snapshot.questionMs;
      clock.practiceSince = null;
      clock.questionSince = null;
      clock.lastActivityAt = at;
      clock.status = status;
      persistPracticeClock(clock, snapshot);
      if (updateView) setElapsedSec(Math.max(0, Math.floor(snapshot.practiceMs / 1000)));
    };

    const resume = (at = Date.now()) => {
      if (clock.status === "submitted" || document.visibilityState === "hidden") return;
      if (clock.status === "running") {
        clock.lastActivityAt = at;
        return;
      }
      clock.practiceSince = at;
      clock.questionSince = at;
      clock.lastActivityAt = at;
      clock.status = "running";
      publish(livePracticeClock(clock, at));
    };

    const markActivity = () => {
      if (clock.status === "submitted" || document.visibilityState === "hidden") return;
      const activityAt = Date.now();
      const idleAt = clock.lastActivityAt + IDLE_PAUSE_MS;
      if (clock.status === "running" && activityAt >= idleAt) {
        pause("idle", idleAt);
      }
      resume(activityAt);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") pause("hidden");
      else resume();
    };
    const onBlur = () => pause("hidden");
    const onFocus = () => {
      markActivity();
    };
    const onPageHide = () => pause("hidden");
    const activityEvents = ["pointermove", "pointerdown", "keydown", "input", "wheel", "touchstart", "scroll"];

    const tick = () => {
      const tickAt = Date.now();
      if (clock.status === "running" && tickAt - clock.lastActivityAt >= IDLE_PAUSE_MS) {
        pause("idle", clock.lastActivityAt + IDLE_PAUSE_MS);
      } else if (clock.status === "running") {
        publish(livePracticeClock(clock, tickAt));
      }
    };

    publish(livePracticeClock(clock, now));
    activityEvents.forEach((name) => window.addEventListener(name, markActivity, { capture: true, passive: true }));
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onPageHide);
    tick();
    const timer = setInterval(tick, 1000);
    return () => {
      clearInterval(timer);
      activityEvents.forEach((name) => window.removeEventListener(name, markActivity, { capture: true }));
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("blur", onBlur);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onPageHide);
      pause("hidden", Date.now(), false);
    };
  }, [practiceIdKey, id]);

  useEffect(() => {
    if (!result || !user || user.role !== "student" || !q?.id || total < 2 || idx !== total - 1) return;
    const config = getStudentQbankSettings();
    if (!config.configured) return;
    const setId = practiceSetId(session.ids);
    if (!setId || hasQbankPromptedSet(setId)) return;
    addQbankPromptedSet(setId);
    const results = { ...(session.results || {}), [q.id]: result };
    const right = Object.values(results).filter((value) => value === "right").length;
    setQbankPrompt({
      total,
      right,
      wrong: Math.max(0, total - right),
    });
  }, [result, user, q?.id, total, idx, session.ids, session.results]);

  const submitPracticeQbank = async () => {
    if (!user || !qbankPrompt || qbankSubmitting) return;
    const config = getStudentQbankSettings();
    if (!config.configured) {
      setQbankPrompt(null);
      return;
    }
    setQbankSubmitting(true);
    try {
      const res = await submitToTeacher({ user });
      toast(res.message);
      if (res.ok && res.result.update?.ok && Number(res.result.update.updated) > 0) {
        setQbankLastUpdateAt(res.result.update.updatedAt);
      }
      setQbankPrompt(null);
    } finally {
      setQbankSubmitting(false);
    }
  };

  if (err) {
    if (errExpired || authExpired) {
      return <AuthExpiredNotice detail="本次作答没有写入档案，请重新登录后再试。" />;
    }
    return (
      <div className="container-narrow practice-page">
        <div className="notice" style={{ borderLeftColor: "var(--bad)" }}>{err}</div>
        <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
          <button type="button" className="btn" onClick={load}>重试</button>
          <Link className="btn btn-quiet" to="/bank">回题库</Link>
        </div>
      </div>
    );
  }
  if (!q) return <div className="container-narrow practice-page"><div className="loading">正在取题…</div></div>;
  const options = choiceOptions(q);
  const autoChoice = isChoiceType(q.type) && options.length > 0;
  const answerLocked = saving || decided || !!result;
  const visualResult = feedback || result;

  return (
    <div
      ref={pageRef}
      className={`container-narrow practice-page practice-question-page${phase === "judged" ? " has-practice-actions" : ""}${visualResult === "right" ? " is-correct" : ""}${visualResult === "wrong" || needError ? " is-wrong" : ""}`}
    >
      <div className="practice-head">
        <Link to={fromBank ? "/bank" : "/practice/start"} className="btn btn-sm btn-quiet">退出</Link>
        <div className="progress-track">
          <div className="progress-fill" style={{ width: `${((idx + 1) / total) * 100}%` }} />
        </div>
        <span className="dim sm num">
          <AnimatedNumber value={`${idx + 1} / ${total}`} />
          <span style={{ marginLeft: 10 }}>
            用时 {String(Math.floor(elapsedSec / 60)).padStart(2, "0")}:{String(elapsedSec % 60).padStart(2, "0")}
          </span>
        </span>
      </div>

      {q.deleted_at && (
        <div className="notice" style={{ marginBottom: 10, borderLeftColor: "var(--bad)" }}>
          本题已删除，学生端不可见。可在上方一键恢复。
        </div>
      )}

      {idx === 0 && !session.noticesSeen && (session.notices || []).map((notice, i) => (
        <div key={i} className="notice" style={{ marginBottom: 8 }}>{notice}</div>
      ))}

      <div className="practice-meta-row">
        <span className="tag">{TYPE_LABEL[q.type] || "计算题"}</span>
        <DifficultyBar level={q.level} />
        {q.kp_main && <span className="tag">{q.kp_main}</span>}
        {q.source && <span className="dim xs">{formatSource(q.source)}</span>}
        {isEditor && !q.deleted_at && (
          <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
            <button type="button" className="btn btn-sm btn-quiet"
              disabled={editorBusy || q.proof_state === "offline"}
              onClick={offlineThis}>
              下架
            </button>
            <button type="button" className="btn btn-sm btn-bad"
              disabled={editorBusy} onClick={deleteThis}>
              删除本题
            </button>
          </div>
        )}
        {isEditor && q.deleted_at && (
          <button type="button" className="btn btn-sm" style={{ marginLeft: "auto" }}
            disabled={editorBusy} onClick={undeleteThis}>
            恢复本题
          </button>
        )}
        <button
          type="button"
          className="btn btn-sm btn-quiet"
          style={{ marginLeft: "auto", fontSize: 11, padding: "0 6px" }}
          onClick={async () => {
            if (!user) { toast("请先登录，再反馈知识点"); return; }
            try {
              await api.reportKp(q.id, user.user_id, "学生反馈：这题的知识点好像不对");
              toast("已反馈，会有人复核这道题的归类");
            } catch (e) { toast(e.message); }
          }}
        >
          知识点有误？
        </button>
      </div>

      {session.why && session.why[q.id] && (
        <div className="practice-reason">
          <span className="practice-reason-label">
            {session.whyMode === "ai" ? "AI 推荐理由" : "推荐理由"}
          </span>
          <span>{formatReason(session.why[q.id])}</span>
        </div>
      )}

      <div className="stem-block practice-stem-block">
        <FavoriteButton
          questionId={q.id}
          initialFavorited={q.is_favorite}
          className="practice-stem-favorite"
        />
        <div className="practice-stem-content">
          <Formula text={q.stem} block />
        </div>
      </div>
      <QuestionImages images={q.images} />

      {autoChoice && (
        <div className="options">
          {options.map((o, i) => (
            <button key={i} type="button"
              className={`option ${isOptionSelected(selIndex, i) ? "on" : ""}${choiceOrigin.index === i ? " is-choice-origin" : ""}`}
              disabled={phase !== "answer" || answerLocked}
              aria-pressed={isOptionSelected(selIndex, i)}
              style={choiceOrigin.index === i
                ? { "--choice-x": `${choiceOrigin.x}px`, "--choice-y": `${choiceOrigin.y}px` }
                : undefined}
              onClick={(event) => chooseChoice(i, event)}>
              <em>{"ABCD"[i] || i + 1}</em>
              <span style={{ flex: 1, minWidth: 0 }}><Formula text={o} /></span>
            </button>
          ))}
        </div>
      )}

      {phase === "answer" && (
        !autoChoice && (
          <button type="button" className="btn btn-primary btn-lg mobile-row-action practice-submit-action" data-sound="feedback" onClick={submit}>对答案</button>
        )
      )}

      {phase === "judged" && (
        <>
          <div className="answer-block">
            {visualResult && (
              <div className="practice-result-effects" aria-hidden="true">
                <svg
                  className="practice-result-mark is-check"
                  viewBox="0 0 36 36"
                  focusable="false"
                >
                  <path pathLength="1" d="M9.5 18.6 15.4 24.4 26.8 12.3" />
                </svg>
                <svg
                  className="practice-result-mark is-cross"
                  viewBox="0 0 36 36"
                  focusable="false"
                >
                  <path pathLength="1" d="M10 10 26 26" />
                  <path pathLength="1" d="M26 10 10 26" />
                </svg>
              </div>
            )}
            <div className="practice-answer-head">
              <div className="label">答案</div>
            </div>
            <Formula text={q.answer} />
          </div>

          <Solution
            steps={q.solution}
            onOpen={() => {
              setSawSolution(true);
              if (attemptIdRef.current && !viewedSent.current) {
                viewedSent.current = true;
                api.markViewed(attemptIdRef.current, user ? user.user_id : undefined).catch(() => {});
              }
            }}
          />

          <div className="practice-review">
            <div className="side-title">你做得怎么样</div>
            {!autoChoice && !answerLocked && (
              <div className="verdict">
                <button type="button" className="btn btn-ok" data-sound="feedback"
                  data-feedback-type="correct" onClick={pickRight}>做对了</button>
                <button type="button" className="btn btn-bad" data-sound="feedback"
                  data-feedback-type="wrong" onClick={pickWrong}>做错了</button>
              </div>
            )}
            {answerLocked && !result && (
              <div className="notice notice-accent">
                {needError
                  ? "已判定：做错了，请选择错因后记录。"
                  : (saving ? "已判定：做对了，正在记录…" : "已判定：做对了。")}
              </div>
            )}
            {needError && !result && (
              <div style={{ marginTop: 16 }}>
                <div className="side-title">错在哪（选一个才能继续）</div>
                <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  {ERRORS.map((k) => (
                    <button key={k} type="button" className={`chip ${errorType === k ? "on" : ""}`}
                      data-sound="feedback" data-feedback-type="chip"
                      disabled={saving || !!result} aria-disabled={saving || !!result}
                      onClick={(event) => pickError(k, event)}>
                      {k}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {saveErr && (
            <div className="notice" style={{ marginTop: 16, borderLeftColor: "var(--bad)" }}>
              记录没写进档案（{saveErr}）。
              {(saveExpired || authExpired) ? (
                <Link to="/login" className="btn btn-sm" style={{ marginLeft: 8 }}>去登录</Link>
              ) : (
                <button type="button" className="btn btn-sm" style={{ marginLeft: 8 }} onClick={() => { const p = attemptRef.current || { res: "wrong", etype: "none" }; persistAttempt(p.res, p.etype); }}>重试</button>
              )}
            </div>
          )}

          {result && (
            <AutoDismissStatus className="practice-record-status">
              已记录：{result === "right" ? "做对了" : `做错了 · ${errorType || "未选错因"}`}
              {!user && "（未登录，未写入档案）"}
            </AutoDismissStatus>
          )}

          {/* AI 面板：做对了立刻出现；做错了必须先选错因，选完才出现 */}
          {(result === "right" || (result === "wrong" && !!errorType)) && <AiPanel questionId={q.id} />}

          <div
            ref={bottomActionsRef}
            className="practice-bottom-actions"
            data-floating-bottom
            aria-label="题目操作"
          >
            {result && (
              <button type="button" className="btn btn-primary btn-lg practice-next-action" onClick={next}
                disabled={saving}>
                {idx + 1 < total ? "下一题" : "完成"}
              </button>
            )}
            <button type="button" className="btn btn-lg btn-quiet"
              disabled={saving}
              onClick={() => {
                if (window.confirm("跳过本题？本题不会写入档案。")) next();
              }}>
              跳过本题
            </button>
            {idx > 0 && (
              <button type="button" className="btn btn-lg btn-quiet"
                onClick={() => {
                  const p = session.ids[idx - 1];
                  const latest = getPractice();
                  const active = latest?.ids?.join("|") === session.ids.join("|") ? latest : session;
                  setPractice({ ...active, index: idx - 1, done: false });
                  nav(`/practice/${p}`);
                }}>
                上一题
              </button>
            )}
            <Link to="/bank" className="btn btn-lg btn-quiet">回题库</Link>
          </div>
        </>
      )}

      {qbankPrompt && (
        <Modal
          title="这套做完了"
          onClose={() => !qbankSubmitting && setQbankPrompt(null)}
          width={460}
        >
          <p className="sm" style={{ marginTop: 0 }}>
            {qbankPrompt.total} 道，对 {qbankPrompt.right} 道，错 {qbankPrompt.wrong} 道。
          </p>
          {elapsedSec > 0 && (
            <p className="sm">
              这一单用了 {formatDuration(elapsedSec)}
              {qbankPrompt.total > 1 && `，平均每题 ${formatDuration(Math.round(elapsedSec / qbankPrompt.total))}`}
              。
            </p>
          )}
          <p className="sm">还没交给老师，现在交吗？</p>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => setQbankPrompt(null)}
              disabled={qbankSubmitting}
            >
              稍后再交
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submitPracticeQbank}
              disabled={qbankSubmitting}
            >
              {qbankSubmitting ? "正在提交…" : "现在提交"}
            </button>
          </div>
        </Modal>
      )}
      <Scratchpad questionId={q.id} />
    </div>
  );
}

function formatDuration(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const secLeft = total % 60;
  if (h > 0) return `${h} 小时 ${m} 分`;
  if (m > 0) return `${m} 分 ${secLeft} 秒`;
  return `${secLeft} 秒`;
}

function Done() {
  const { user } = useApp();
  const s = getPractice();
  const nav = useNavigate();
  const [exporting, setExporting] = useState(false);
  const ids = (s && s.ids) || [];
  const llm = getLlm();
  let spentSec = 0;
  try {
    spentSec = Number(localStorage.getItem("gs_practice_last_duration") || 0) || 0;
  } catch (e) { /* 忽略 */ }
  const perQuestion = ids.length > 0 ? Math.round(spentSec / ids.length) : 0;

  return (
    <div className="container-narrow practice-page" style={{ textAlign: "center" }}>
      <div className="hero-band">
        <div className="label">完成</div>
        <h1 className="h1" style={{ marginTop: 8 }}>这一单做完了</h1>
        <p className="lead" style={{ marginTop: 10 }}>
          共 {ids.length} 道。去档案看看哪些知识点动了，或者把这一单导成 PDF 打出来重做。
        </p>
        {spentSec > 0 && (
          <p className="lead" style={{ marginTop: 6 }}>
            这一单用了 <strong className="num">{formatDuration(spentSec)}</strong>
            {ids.length > 1 && (
              <span className="dim"> · 平均每题 {formatDuration(perQuestion)}</span>
            )}
          </p>
        )}
      </div>
      <div style={{ display: "flex", gap: 10, justifyContent: "center", marginTop: 32, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-primary btn-lg" onClick={() => nav("/me")}>看档案</button>
        <button type="button" className="btn btn-lg" onClick={() => setExporting(true)} disabled={ids.length === 0}>
          导出这一单 PDF
        </button>
        <button type="button" className="btn btn-lg btn-quiet" onClick={() => nav("/practice/start")}>再练一单</button>
      </div>
      {exporting && (
        <ExportDialog ids={ids} userId={user ? user.user_id : undefined}
          title="导出这一单" onClose={() => setExporting(false)} defaultMode="both" />
      )}
      {!llm.key && (
        <p className="dim xs" style={{ marginTop: 24 }}>
          想让 AI 讲错题，去 <Link to="/settings" style={{ color: "var(--accent)" }}>设置</Link> 填一个自己的 Key。
        </p>
      )}
    </div>
  );
}

export default function Practice() {
  const { id } = useParams();
  if (id === "start") return <Setup />;
  if (id === "__done") return <Done />;
  return <Question id={id} />;
}
