import { getStudentQbankSettings } from "./store.js";

export const DEFAULT_CLOUD_ADMIN_ADDRESS = "https://gaoshu-cloud.onrender.com";
const REQUEST_TIMEOUT_MS = 15000;

function adminError(message, { status = 0, code = "" } = {}) {
  const error = new Error(message);
  if (status) error.status = status;
  if (code) error.code = code;
  return error;
}

export function normalizeCloudAdminAddress(value) {
  let address = String(value || "").trim();
  if (!address) return DEFAULT_CLOUD_ADMIN_ADDRESS;
  if (!/^https?:\/\//i.test(address)) address = `http://${address}`;
  return address.replace(/\/+$/, "");
}

export function cloudAdminAddress() {
  const configured = getStudentQbankSettings().address;
  return normalizeCloudAdminAddress(configured || DEFAULT_CLOUD_ADMIN_ADDRESS);
}

function responseDetail(data, status) {
  if (status === 401) return "管理员口令不正确";
  const detail = data?.detail;
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (typeof detail?.message === "string" && detail.message.trim()) {
    return detail.message.trim();
  }
  return `云端请求失败（${status || "网络异常"}）`;
}

async function requestCloudAdmin(
  address,
  path,
  adminSecret,
  { method = "GET", body } = {},
) {
  const base = normalizeCloudAdminAddress(address);
  const secret = String(adminSecret || "").trim();
  if (!secret) throw adminError("请输入管理员口令", { code: "admin_secret_missing" });
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    throw adminError("当前处于离线状态", { code: "offline" });
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
    : null;
  const headers = { "X-Admin-Secret": secret };
  if (body !== undefined) headers["Content-Type"] = "application/json";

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
    throw adminError(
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
    throw adminError(responseDetail(data, response.status), {
      status: response.status,
      code: response.status === 401
        ? "admin_secret_incorrect"
        : "cloud_admin_request_failed",
    });
  }
  return data;
}

export async function listCloudTeacherAccounts(address, adminSecret) {
  const data = await requestCloudAdmin(
    address,
    "/api/admin/teacher-accounts",
    adminSecret,
  );
  if (!Array.isArray(data?.teachers)) {
    throw adminError("云端返回的教师列表不完整", { code: "cloud_admin_invalid_list" });
  }
  return data.teachers;
}

export async function createCloudTeacherAccount(
  address,
  adminSecret,
  nickname,
  password,
) {
  const data = await requestCloudAdmin(
    address,
    "/api/admin/teacher-accounts",
    adminSecret,
    {
      method: "POST",
      body: { nickname, password },
    },
  );
  if (!data?.teacher) {
    throw adminError("云端返回的新教师信息不完整", { code: "cloud_admin_invalid_teacher" });
  }
  return data.teacher;
}

export async function disableCloudTeacherAccount(address, adminSecret, id) {
  const data = await requestCloudAdmin(
    address,
    `/api/admin/teacher-accounts/${encodeURIComponent(String(id))}/disable`,
    adminSecret,
    { method: "POST" },
  );
  if (!data?.teacher) {
    throw adminError("云端返回的停用结果不完整", { code: "cloud_admin_invalid_teacher" });
  }
  return data.teacher;
}
