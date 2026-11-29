import { getCloudTeacherAuth, setCloudTeacherAuth } from "./store.js";

export const CLOUD_TEACHER_TOKEN_PREFIX = "teacher-account-v1|";
const REQUEST_TIMEOUT_MS = 15000;

export function isCloudTeacherToken(token) {
  return String(token || "").startsWith(CLOUD_TEACHER_TOKEN_PREFIX);
}

function cloudError(message, { status = 0, code = "" } = {}) {
  const error = new Error(message);
  if (status) error.status = status;
  if (code) error.code = code;
  return error;
}

function defaultErrorMessage(status) {
  if (status === 401) return "密码错误";
  if (status === 403) return "账号已停用";
  return `云端请求失败（${status || "网络异常"}）`;
}

function responseDetail(data, status) {
  const detail = data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (typeof detail?.message === "string" && detail.message.trim()) {
    return detail.message.trim();
  }
  return defaultErrorMessage(status);
}

async function requestCloudJson(address, path, { method = "GET", token = "", body } = {}) {
  const base = String(address || "").replace(/\/+$/, "");
  if (!base) throw cloudError("没有配置云端地址", { code: "cloud_address_missing" });
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw cloudError("当前处于离线状态", { code: "offline" });
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : null;
  const headers = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (token) headers.Authorization = `Bearer ${token}`;

  let response;
  try {
    response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller?.signal,
    });
  } catch (error) {
    const timedOut = error?.name === "AbortError";
    throw cloudError(
      timedOut ? "云端响应超时，请稍后再试" : "暂时连不上云端，请检查网络后再试",
      { code: timedOut ? "cloud_timeout" : "network" },
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { detail: text };
  }
  if (!response.ok || data?.ok === false) {
    throw cloudError(responseDetail(data, response.status), {
      status: response.status,
      code: response.status === 401
        ? "cloud_bad_password"
        : response.status === 403
          ? "cloud_account_disabled"
          : "cloud_request_failed",
    });
  }
  return data;
}

function profileFromAuth(auth) {
  const teacher = auth?.teacher || {};
  const id = teacher.id ?? teacher.teacher_id ?? teacher.nickname ?? "";
  return {
    user_id: `cloud-teacher-${id}`,
    nickname: String(teacher.nickname || "").trim(),
    role: "teacher",
    token: String(auth?.token || ""),
  };
}

export async function loginCloudTeacher(nickname, password, address) {
  const data = await requestCloudJson(address, "/api/teacher-accounts/login", {
    method: "POST",
    body: { nickname, password },
  });
  if (!data?.token || !data?.teacher) {
    throw cloudError("云端返回的教师凭证不完整", { code: "cloud_invalid_login" });
  }

  const auth = setCloudTeacherAuth({
    token: data.token,
    token_type: data.token_type || "Bearer",
    expires_at: data.expires_at || "",
    teacher: data.teacher,
  });
  return {
    ...profileFromAuth(auth),
    token_type: auth.token_type,
    expires_at: auth.expires_at,
  };
}

export async function getCloudTeacherProfile(token, address) {
  const cached = getCloudTeacherAuth(token);
  try {
    const data = await requestCloudJson(address, "/api/teacher-accounts/me", { token });
    if (!data?.teacher) {
      throw cloudError("云端返回的教师身份不完整", { code: "cloud_invalid_profile" });
    }
    const auth = setCloudTeacherAuth({
      token,
      token_type: cached?.token_type || "Bearer",
      expires_at: cached?.expires_at || "",
      teacher: data.teacher,
    }, { keepExpiry: true });
    return profileFromAuth(auth);
  } catch (error) {
    if (cached) return profileFromAuth(cached);
    throw error;
  }
}
