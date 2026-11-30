import React, { useEffect, useLayoutEffect, useRef, useState } from "react";

/**
 * 小问号：点一下才展开说明，避免把解释文字常驻在页面上。
 * 用法：<Hint text="按艾宾浩斯遗忘曲线折算……" />
 */
export default function Hint({ text, label = "说明" }) {
  const [open, setOpen] = useState(false);
  const [tooltipOffset, setTooltipOffset] = useState(0);
  const boxRef = useRef(null);
  const triggerRef = useRef(null);
  const tooltipRef = useRef(null);

  useLayoutEffect(() => {
    if (!open) {
      setTooltipOffset(0);
      return undefined;
    }

    const reposition = () => {
      const trigger = triggerRef.current;
      const tooltip = tooltipRef.current;
      if (!trigger || !tooltip) return;

      const viewportWidth = document.documentElement.clientWidth || window.innerWidth;
      const triggerRect = trigger.getBoundingClientRect();
      const tooltipRect = tooltip.getBoundingClientRect();
      const maxLeft = Math.max(8, viewportWidth - tooltipRect.width - 8);
      const targetLeft = Math.min(Math.max(triggerRect.left, 8), maxLeft);
      setTooltipOffset(targetLeft - tooltipRect.left);
    };

    reposition();
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("resize", reposition);
      window.visualViewport?.removeEventListener("resize", reposition);
    };
  }, [open, text]);

  useEffect(() => {
    if (!open) return undefined;
    const onDocClick = (event) => {
      if (boxRef.current && !boxRef.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => { if (event.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <span ref={boxRef} style={{ position: "relative", display: "inline-flex", alignItems: "center" }}>
      <button
        ref={triggerRef}
        type="button"
        className="hint-trigger"
        aria-label={label}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        style={{
          marginLeft: 6,
          borderRadius: "50%",
          border: "1px solid var(--line-2)",
          background: "var(--paper)",
          color: "var(--ink-3)",
          cursor: "pointer",
          flex: "0 0 auto",
        }}
      >
        ?
      </button>
      {open && (
        <div
          ref={tooltipRef}
          role="tooltip"
          style={{
            position: "absolute", top: 22, left: 0, zIndex: 30,
            width: "min(280px, calc(100vw - 32px))", padding: "10px 12px",
            maxWidth: "calc(100vw - 32px)", boxSizing: "border-box",
            background: "var(--paper)", border: "1px solid var(--line)",
            borderRadius: "var(--r-sm, 6px)", boxShadow: "0 6px 20px rgba(0,0,0,.12)",
            fontSize: "var(--xs, 12px)", lineHeight: 1.7, color: "var(--ink-2)",
            textTransform: "none", letterSpacing: "normal",
            whiteSpace: "normal", overflowWrap: "anywhere",
            transform: `translateX(${tooltipOffset}px)`,
          }}
        >
          {text}
        </div>
      )}
    </span>
  );
}
