import React from "react";
import "../styles/image-import.css";

const STEP_MARKS = ["①", "②", "③", "④", "⑤"];

function diagnosticEnabled() {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("diag") === "1";
}

export function imageImportErrorMessage(error, file) {
  const name = String(error?.name || "");
  const message = String(error?.message || error || "");
  const technicalText = `${name} ${message}`;
  const fileType = String(file?.type || "");

  if (/FileTooLarge|too large|文件.*超过|超过.*上限|20\s*MB/i.test(technicalText)) {
    return "图片太大（超过 20MB），换一张";
  }
  if (/Timeout|timeout|超时/i.test(technicalText)) {
    return "图片处理超时，请重试";
  }
  if (/UnsupportedFile|文件头|签名/i.test(technicalText)) {
    return fileType.startsWith("image/")
      ? "这张图片读不出来，换一张试试"
      : "只能选图片文件";
  }
  if (
    /NotReadable|Encoding|decode|解码|读取|0 字节|无内容|格式|损坏/i
      .test(technicalText)
  ) {
    return "这张图片读不出来，换一张试试";
  }
  if (/Quota|storage|IndexedDB|存储|容量|空间/i.test(technicalText)) {
    return "这台设备空间不够了，换一张小一点的图再试";
  }
  return "图片处理失败，请重试";
}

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
  if (!diagnosticEnabled() || !report?.files?.length) return null;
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
    </section>
  );
}
