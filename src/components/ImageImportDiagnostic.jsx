import React from "react";
import "../styles/image-import.css";

const STEP_MARKS = ["①", "②", "③", "④", "⑤"];

function statusText(file) {
  if (file.status === "success") return "成功";
  if (file.status === "failed") return "失败";
  return "处理中";
}

function stepText(step) {
  const mark = STEP_MARKS[step.step - 1] || String(step.step);
  if (step.status === "running") {
    return `${mark} ${step.label}：处理中…`;
  }
  if (step.status === "failed") {
    return `${mark} ${step.label}：失败 ${step.detail || ""}`.trim();
  }
  return `${mark} ${step.label}：OK${step.detail ? ` ${step.detail}` : ""}`;
}

export default function ImageImportDiagnostic({ report, label = "导入" }) {
  if (!report?.files?.length) return null;
  const total = report.files.length;
  const succeeded = report.files.filter((file) => file.status === "success").length;
  const failed = report.files.filter((file) => file.status === "failed").length;
  const processing = total - succeeded - failed;

  return (
    <section
      className="image-import-diagnostic"
      aria-live="polite"
      aria-label={`${label}诊断`}
      data-image-import-diagnostic={report.kind || ""}
    >
      <div className="image-import-diagnostic-head">
        <strong>{label}诊断：收到文件 {total} 个</strong>
        <span>{report.kind === "background" ? "IndexedDB" : "附件"}</span>
      </div>
      {report.files.map((file, index) => (
        <div className="image-import-diagnostic-file" key={file.key || index}>
          {total > 1 && (
            <p className="image-import-diagnostic-file-name">
              文件 {index + 1} · {statusText(file)}
            </p>
          )}
          {file.steps.map((step) => (
            <p
              className={`image-import-diagnostic-line is-${step.status}`}
              key={`${file.key}-${step.step}`}
            >
              {stepText(step)}
            </p>
          ))}
          {file.finalDetail && (
            <p className="image-import-diagnostic-failure">{file.finalDetail}</p>
          )}
        </div>
      ))}
      <p className="image-import-diagnostic-result">
        结果：成功 {succeeded} 张，失败 {failed} 张
        {processing ? `，处理中 ${processing} 张` : ""}
      </p>
      <small>此区会保留到下一次导入，可截图反馈。</small>
    </section>
  );
}
