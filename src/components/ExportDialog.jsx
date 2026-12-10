import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import html2canvas from "html2canvas";
import { jsPDF } from "jspdf";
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
const A4_WIDTH_PX = 794;
const A4_HEIGHT_PX = 1123;
const A4_WIDTH_MM = 210;
const A4_HEIGHT_MM = 297;
const EXPORT_SCALE = 2;
const PAGE_PADDING_TOP = 45;
const PAGE_PADDING_BOTTOM = 53;

const waitForPaint = async () => {
  await new Promise((resolve) => {
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(resolve);
    });
  });
  if (document.fonts?.ready) await document.fonts.ready;
  await new Promise((resolve) => window.setTimeout(resolve, 100));
};

const exportFileName = (date = new Date()) => {
  const pad = (value) => String(value).padStart(2, "0");
  const stamp = [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "_",
    pad(date.getHours()),
    pad(date.getMinutes()),
  ].join("");
  return `高数练习单_${stamp}.pdf`;
};

const downloadBlob = (blob, fileName) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.style.display = "none";
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
};

const outerHeight = (element) => {
  const style = window.getComputedStyle(element);
  return (
    element.getBoundingClientRect().height +
    (Number.parseFloat(style.marginTop) || 0) +
    (Number.parseFloat(style.marginBottom) || 0)
  );
};

const buildPdfPages = (sheet, perPage) => {
  const header = sheet.querySelector(".local-print-header");
  const itemNodes = [...sheet.querySelectorAll(".local-print-item")];
  const contentHeight = A4_HEIGHT_PX - PAGE_PADDING_TOP - PAGE_PADDING_BOTTOM;
  const pageGroups = [];
  let currentItems = [];
  let currentHeight = header ? outerHeight(header) : 0;

  itemNodes.forEach((item) => {
    const itemHeight = outerHeight(item);
    const reachedPerPage = currentItems.length >= perPage;
    const wouldOverflow =
      currentItems.length > 0 && currentHeight + itemHeight > contentHeight;

    if (reachedPerPage || wouldOverflow) {
      pageGroups.push(currentItems);
      currentItems = [];
      currentHeight = 0;
    }

    currentItems.push(item);
    currentHeight += itemHeight;
  });
  if (currentItems.length > 0) pageGroups.push(currentItems);
  if (pageGroups.length === 0) pageGroups.push([]);

  const captureRoot = document.createElement("div");
  Object.assign(captureRoot.style, {
    position: "fixed",
    left: "-99999px",
    top: "0",
    width: `${A4_WIDTH_PX}px`,
    background: "#fff",
  });

  const pages = pageGroups.map((items, pageIndex) => {
    const page = document.createElement("section");
    page.className = "local-print-page";
    page.dataset.pdfPage = String(pageIndex + 1);
    if (pageIndex === 0 && header) page.appendChild(header.cloneNode(true));
    items.forEach((item) => page.appendChild(item.cloneNode(true)));
    captureRoot.appendChild(page);
    return page;
  });
  document.body.appendChild(captureRoot);
  return { captureRoot, pages };
};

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
  const printSheetRef = useRef(null);

  useEffect(() => {
    if (!printData) return undefined;
    let cancelled = false;

    const createPdf = async () => {
      try {
        await waitForPaint();
        if (cancelled) return;

        const sheet = printSheetRef.current;
        if (!sheet) throw new Error("没有找到可导出的练习单内容");

        const { captureRoot, pages } = buildPdfPages(
          sheet,
          Math.max(1, Number(printData.perPage) || 1),
        );

        try {
          const pdf = new jsPDF({
            orientation: "portrait",
            unit: "mm",
            format: "a4",
            compress: true,
          });

          for (let index = 0; index < pages.length; index += 1) {
            const pageCanvas = await html2canvas(pages[index], {
              backgroundColor: "#ffffff",
              logging: false,
              scale: EXPORT_SCALE,
              useCORS: true,
              width: A4_WIDTH_PX,
              height: A4_HEIGHT_PX,
            });
            if (cancelled) return;

            if (index > 0) pdf.addPage();
            pdf.addImage(
              pageCanvas.toDataURL("image/jpeg", 0.94),
              "JPEG",
              0,
              0,
              A4_WIDTH_MM,
              A4_HEIGHT_MM,
              undefined,
              "FAST",
            );
          }

          downloadBlob(pdf.output("blob"), exportFileName());
        } finally {
          captureRoot.remove();
        }

        setPrintData(null);
        setBusy(false);
        play("ok");
        toast("已生成 PDF，请在手机的通知栏或“下载”里查看");
      } catch (error) {
        if (cancelled) return;
        const message = error?.message || "未知错误";
        setPrintData(null);
        setBusy(false);
        setErr(`生成 PDF 失败：${message}`);
        play("warn");
        toast(`生成 PDF 失败：${message}`);
      }
    };

    createPdf();
    return () => {
      cancelled = true;
    };
  }, [printData, toast]);

  const toggleLevel = (lv) =>
    setLevels((s) => (s.includes(lv) ? s.filter((x) => x !== lv) : [...s, lv]));

  const run = async () => {
    if (busy) return;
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

      setPrintData({
        items,
        perPage,
        mode,
        blank,
        title: mode === "answer"
          ? "高等数学 · 答案卷"
          : "一人一档高等数学练习推荐系统 · 练习单",
      });
    } catch (e) {
      play("warn");
      setErr(e.message);
      setErrExpired(api.isAuthExpired(e));
      setBusy(false);
      toast(`生成 PDF 失败：${e.message || "未知错误"}`);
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
          {busy ? "正在生成 PDF…" : `生成 PDF（${ids.length} 道）`}
        </button>
        <button type="button" className="btn" onClick={onClose}>取消</button>
      </div>
    </Modal>

    {printData && createPortal(
      <section
        ref={printSheetRef}
        className="local-print-sheet"
        aria-label="待打印练习单"
        style={{
          "--answer-height": `${Math.max(20, printData.blank * 7)}mm`,
          left: "-99999px",
          position: "fixed",
          top: 0,
          width: `${A4_WIDTH_PX}px`,
        }}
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
