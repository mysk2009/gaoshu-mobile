// 反馈邮箱：学生和老师分开收，改这里就行
export const STUDENT_FEEDBACK_EMAIL = "mysk2008@outlook.com";
export const TEACHER_FEEDBACK_EMAIL = "1556804606@qq.com";
export const MOBILE_APP_VERSION = "1.9";

const COPIED_TOAST_ID = "gaoshu-feedback-toast";

function feedbackAddress(kind) {
  return kind === "teacher" ? TEACHER_FEEDBACK_EMAIL : STUDENT_FEEDBACK_EMAIL;
}

function currentPage(ctx) {
  if (ctx.page) return String(ctx.page);
  if (typeof window === "undefined") return "";
  return window.location.pathname || "";
}

function devicePrefix(ctx) {
  const source = ctx.device
    || (typeof navigator === "undefined" ? "" : navigator.userAgent);
  return String(source || "").trim().slice(0, 8);
}

export function feedbackMailto(kind = "student", ctx = {}) {
  const to = feedbackAddress(kind);
  const who = kind === "teacher" ? "老师" : "学生";
  const subject = `[${who}反馈] ${ctx.title || "使用建议"}`;
  const body = [
    `角色：${who}`,
    `版本：${ctx.version || MOBILE_APP_VERSION}`,
    `设备：${devicePrefix(ctx)}`,
    `页面：${currentPage(ctx)}`,
    "",
    "问题或建议（请写在这行下面）：",
    "",
  ].join("\n");
  return `mailto:${to}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
}

async function copyFeedbackAddress(kind) {
  const email = feedbackAddress(kind);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(email);
      return true;
    }
  } catch (error) {
    // 继续走兼容复制。
  }

  try {
    const input = document.createElement("textarea");
    input.value = email;
    input.setAttribute("readonly", "");
    input.style.position = "fixed";
    input.style.opacity = "0";
    document.body.appendChild(input);
    input.select();
    const copied = document.execCommand("copy");
    input.remove();
    return copied;
  } catch (error) {
    return false;
  }
}

export function showToast(message, duration = 3200) {
  if (typeof document === "undefined") return;
  document.getElementById(COPIED_TOAST_ID)?.remove();
  const toast = document.createElement("div");
  toast.id = COPIED_TOAST_ID;
  toast.className = "toast";
  toast.setAttribute("role", "status");
  toast.setAttribute("aria-live", "polite");
  toast.textContent = String(message || "").trim();
  document.body.appendChild(toast);
  window.setTimeout(() => toast.remove(), duration);
}

function showCopyToast(copied) {
  showToast(
    copied ? "邮箱已复制" : "邮箱复制失败，请稍后重试",
    2600,
  );
}

export async function openFeedback(kind = "student", ctx = {}) {
  const mailto = feedbackMailto(kind, ctx);
  let leftPage = false;

  const markLeftPage = () => {
    if (document.visibilityState === "hidden") leftPage = true;
  };

  try {
    document.addEventListener("visibilitychange", markLeftPage);
    window.location.href = mailto;
  } catch (error) {
    showCopyToast(await copyFeedbackAddress(kind));
    return;
  }

  // mailto 没有可靠的唤起失败事件；页面仍停留在前台时复制地址兜底。
  window.setTimeout(async () => {
    document.removeEventListener("visibilitychange", markLeftPage);
    if (leftPage || document.visibilityState !== "visible") return;
    if (typeof document.hasFocus === "function" && !document.hasFocus()) return;
    showCopyToast(await copyFeedbackAddress(kind));
  }, 1200);
}
