import React, { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import Modal from "./Modal";
import DifficultyBar from "./DifficultyBar";
import Formula from "./Formula";
import * as api from "../lib/api";
import { getQuestions } from "../lib/localdb";
import { useApp } from "../App";
import { play } from "../lib/sound";

const MODES = [["paper", "题卷"], ["answer", "答案卷"], ["both", "题卷 + 答案"]];
const PER_PAGE = [2, 3, 4, 6];

/** 导出 PDF 的参数面板：模式 / 每页几道 / 留白行数 / 只导指定难度 */
export default function ExportDialog({ ids = [], title = "导出 PDF", userId, onClose, defaultMode = "paper" }) {
  const { toast, authExpired } = useApp();
  const [mode, setMode] = useState(defaultMode);
  const [perPage, setPerPage] = useState(4);
  const [blank, setBlank] = useState(6);
  const [levels, setLevels] = useState([]);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [errExpired, setErrExpired] = useState(false);
  const [printData, setPrintData] = useState(null);

  useEffect(() => {
    if (!printData) return undefined;
    let cancelled = false;
    const frame = window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        if (cancelled) return;
        window.print();
        setBusy(false);
        toast("已打开系统打印，请选择“存储为 PDF”");
      });
    });
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frame);
    };
  }, [printData, toast]);

  const toggleLevel = (lv) =>
    setLevels((s) => (s.includes(lv) ? s.filter((x) => x !== lv) : [...s, lv]));

  const run = async () => {
    setBusy(true); setErr(""); setErrExpired(false);
    try {
      const localQuestions = await getQuestions();
      const byId = new Map(localQuestions.map((question) => [String(question.id), question]));
      const missingIds = ids.filter((id) => !byId.has(String(id)));
      const remote = await Promise.allSettled(
        missingIds.map((id) => api.question(id)),
      );
      remote.forEach((result) => {
        if (result.status === "fulfilled" && result.value?.id != null) {
          byId.set(String(result.value.id), result.value);
        }
      });

      const items = ids
        .map((id) => byId.get(String(id)))
        .filter(Boolean)
        .filter((question) => levels.length === 0 || levels.includes(Number(question.level)));
      if (items.length === 0) {
        throw new Error("没有找到可打印的题目，请重新选题后再试");
      }

      play("ok");
      setPrintData({
        items,
        mode,
        blank,
        title: mode === "answer"
          ? "高等数学 · 答案卷"
          : "大学数学学科题目推荐系统 · 练习单",
      });
    } catch (e) {
      play("warn");
      setErr(e.message);
      setErrExpired(api.isAuthExpired(e));
      setBusy(false);
    }
  };

  return (
    <>
    <Modal title={title} onClose={onClose} width={480}>
      <div className="field">
        <label>导出什么</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {MODES.map(([k, label]) => (
            <button key={k} type="button" className={`chip ${mode === k ? "on" : ""}`} onClick={() => setMode(k)}>
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label>每页几道</label>
        <div style={{ display: "flex", gap: 6 }}>
          {PER_PAGE.map((n) => (
            <button key={n} type="button" className={`chip ${perPage === n ? "on" : ""}`} onClick={() => setPerPage(n)}>
              {n} 道
            </button>
          ))}
        </div>
      </div>

      <div className="field">
        <label htmlFor="bl">每题留白（行）</label>
        <input id="bl" className="input" type="number" min={0} max={20} value={blank}
          onChange={(e) => setBlank(Math.max(0, Math.min(20, Number(e.target.value) || 0)))} />
        <div className="dim xs">做手写题用 4–8 行；只当题单看可以填 0。</div>
      </div>

      <div className="field">
        <label>只导这些难度（不选就是全部）</label>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {[0, 1, 2, 3, 4, 5].map((lv) => (
            <button key={lv} type="button" className={`chip ${levels.includes(lv) ? "on" : ""}`} onClick={() => toggleLevel(lv)}>
              <span className="num">L{lv}</span>
              <DifficultyBar level={lv} />
            </button>
          ))}
        </div>
      </div>

      {err && (
        <div className="notice" style={{ borderLeftColor: "var(--bad)", marginBottom: 12 }}>
          {err}
          {(errExpired || authExpired) && (
            <Link to="/login" className="btn btn-sm" style={{ marginLeft: 8 }}>去登录</Link>
          )}
        </div>
      )}

      <div style={{ display: "flex", gap: 8, marginTop: 20 }}>
        <button type="button" className="btn btn-primary" style={{ flex: 1 }} onClick={run} disabled={busy || ids.length === 0}>
          {busy ? "正在排版…" : `生成 PDF（${ids.length} 道）`}
        </button>
        <button type="button" className="btn" onClick={onClose}>取消</button>
      </div>
    </Modal>

    {printData && createPortal(
      <section
        className="local-print-sheet"
        aria-label="待打印练习单"
        style={{ "--answer-height": `${Math.max(20, printData.blank * 7)}mm` }}
      >
        <header className="local-print-header">
          <span>GAOSHU MOBILE · PRACTICE SHEET</span>
          <h1>{printData.title}</h1>
          <p>
            姓名：____________________　日期：{new Intl.DateTimeFormat("zh-CN").format(new Date())}　
            共 {printData.items.length} 道
          </p>
        </header>
        <div className="local-print-list">
          {printData.items.map((question, index) => (
            <article className="local-print-item" key={question.id}>
              <span className="local-print-order">{String(index + 1).padStart(2, "0")}</span>
              <div className="local-print-copy">
                <div className="local-print-meta">
                  <span>L{question.level ?? "?"}</span>
                  <span>{question.type || "未分类"}</span>
                  {question.kp && <span>{question.kp}</span>}
                </div>
                <div className="local-print-stem"><Formula text={question.stem} /></div>
                {printData.mode !== "answer" && (
                  <div className="local-print-answer-space">答题区</div>
                )}
                {printData.mode !== "paper" && (
                  <div className="local-print-solution">
                    <strong>答案：</strong><Formula text={String(question.answer || "暂无")} />
                    {Array.isArray(question.solution) && question.solution.length > 0 && (
                      <div className="local-print-steps">
                        {question.solution.map((step, stepIndex) => (
                          <div key={stepIndex}><Formula text={String(step || "")} /></div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>
      </section>,
      document.body,
    )}
    </>
  );
}
