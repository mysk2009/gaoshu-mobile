import React, { useEffect, useState } from "react";

const THINKING_WAIT_MS = 10_000;

export default function AiModeSwitches({
  thinking,
  web,
  busy = false,
  onToggleThinking,
  onToggleWeb,
  disabled = false,
  className = "",
}) {
  const [thinkingSlow, setThinkingSlow] = useState(false);

  useEffect(() => {
    if (!busy || !thinking) {
      setThinkingSlow(false);
      return undefined;
    }
    setThinkingSlow(false);
    const timer = window.setTimeout(
      () => setThinkingSlow(true),
      THINKING_WAIT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [busy, thinking]);

  const thinkingText = busy && thinking
    ? (thinkingSlow ? "还在想，稍等" : "深度思考中…")
    : `深度思考 ${thinking ? "开" : "关"}`;

  return (
    <div className={`ai-switch-row ${className}`.trim()}>
      <button
        type="button"
        className={`ai-mode-switch${thinking ? " is-on" : ""}${busy && thinking ? " is-thinking" : ""}`}
        role="switch"
        aria-checked={thinking}
        aria-label="深度思考开关"
        title={thinking ? "深度思考已开：使用高强度推理" : "深度思考已关：使用普通回复"}
        onClick={onToggleThinking}
        disabled={disabled || busy}
      >
        <i aria-hidden="true" />
        {thinkingText}
      </button>
      <button
        type="button"
        className={`ai-mode-switch ai-web-switch${web ? " is-on" : ""}`}
        role="switch"
        aria-checked={web}
        aria-label="联网搜索开关"
        title={web ? "联网已开：可搜索网络公开信息" : "联网已关：只用模型已有知识"}
        onClick={onToggleWeb}
        disabled={disabled || busy}
      >
        <i aria-hidden="true" />
        联网 {web ? "开" : "关"}
      </button>
    </div>
  );
}
