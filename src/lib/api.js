// 所有 HTTP 调用集中在这里，组件不许直接 fetch
import { clearUser, getAdminToken, getStudentQbankSettings, getUser } from "./store.js";
import {
  localAdminExport,
  localMultipart,
  localRequest,
  loginLocalUser,
} from "./localApi.js";
import {
  getCloudTeacherProfile,
  isCloudTeacherToken,
  loginCloudTeacher,
} from "./teacherCloud.js";
import {
  cloudAdminAddress,
  createCloudTeacherAccount,
  disableCloudTeacherAccount,
  listCloudTeacherAccounts,
} from "./teacherAdmin.js";

const JSON_HEADERS = { "Content-Type": "application/json" };
const AUTH_EXPIRED_MESSAGE = "登录已失效，请重新登录";
const ADMIN_AUTH_ERROR_MESSAGE = "管理员口令不正确";
let logoutInProgress = false;

const encodeToken = (token) => {
  const value = String(token ?? "");
  return /[^\x20-\x7E]/.test(value) ? encodeURIComponent(value) : value;
};

// 当前登录用户的 token（老师用）。admin 类接口会自动带上它，
// 后端据此允许"老师本人"进导入/审批，而全局操作仍只认管理员口令。
let currentAuthToken = "";
export const setCurrentAuthToken = (value) => {
  currentAuthToken = value ? String(value) : "";
};

const adminTokenHeaders = (token) => {
  const value = encodeToken(token);
  const headers = value ? { "X-Admin-Token": value } : {};
  if (currentAuthToken) headers.Authorization = `Bearer ${currentAuthToken}`;
  return headers;
};

export const setLoggingOut = (value) => { logoutInProgress = !!value; };

function fieldName(location) {
  if (!Array.isArray(location)) return "";
  return String(location.filter((part) => part !== "body" && part !== "query").at(-1) || "");
}

export function formatApiDetail(detail, fallback = "请求失败") {
  if (typeof detail === "string" && detail.trim()) return detail.trim();
  if (Array.isArray(detail)) {
    const messages = detail.map((item) => {
      if (typeof item === "string") return item;
      if (!item || typeof item !== "object") return "请求参数不合法";
      const field = fieldName(item.loc);
      if (item.type === "missing") return `缺少字段${field ? ` ${field}` : ""}`;
      if (field) return `字段 ${field} 不合法`;
      return "请求参数不合法";
    });
    return [...new Set(messages)].join("；") || fallback;
  }
  if (detail && typeof detail === "object") {
    if (typeof detail.message === "string" && detail.message.trim()) {
      return detail.message.trim();
    }
    const field = fieldName(detail.loc);
    if (detail.type === "missing") return `缺少字段${field ? ` ${field}` : ""}`;
    if (field) return `字段 ${field} 不合法`;
  }
  return fallback;
}

function apiError(data, status) {
  return formatApiDetail(data?.detail, `请求失败（${status}）`);
}

function attachApiDetail(err, data) {
  if (data?.detail && typeof data.detail === "object" && !Array.isArray(data.detail)) {
    err.payload = data.detail;
    if (data.detail.code) err.code = String(data.detail.code);
    if (data.detail.pages != null) err.pages = Number(data.detail.pages);
  }
  return err;
}

function authHeader() {
  const u = getUser();
  return u && u.token ? { Authorization: `Bearer ${u.token}` } : {};
}

function headerValue(headers, name) {
  const target = String(name || "").toLowerCase();
  const entry = Object.entries(headers || {}).find(
    ([key]) => String(key).toLowerCase() === target,
  );
  return entry ? String(entry[1] ?? "").trim() : "";
}

export function friendlyErrorMessage(
  error,
  fallback = "暂时没能载入题库，请点「重新载入」再试。",
) {
  const message = String(error?.message || "").trim();
  if (
    !message ||
    !/[\u3400-\u9fff]/.test(message) ||
    /(?:Internal error|QuotaExceededError|DOMException|SecurityError|NotFoundError|VersionError)/i.test(message)
  ) {
    return fallback;
  }
  return message;
}

function hasAdminCredentials(headers) {
  return Boolean(
    headerValue(headers, "X-Admin-Token")
    || headerValue(headers, "X-Admin-Secret"),
  );
}

function adminAuthError() {
  const err = new Error(ADMIN_AUTH_ERROR_MESSAGE);
  err.code = "admin_credentials_incorrect";
  err.status = 401;
  return err;
}

function authExpiredError() {
  clearUser();
  if (logoutInProgress) {
    const err = new Error(AUTH_EXPIRED_MESSAGE);
    err.code = "logout";
    err.status = 401;
    return err;
  }
  try {
    window.dispatchEvent(new Event("gs-auth-expired"));
  } catch (e) { /* 非浏览器环境只抛错 */ }
  const err = new Error(AUTH_EXPIRED_MESSAGE);
  err.code = "auth_expired";
  err.status = 401;
  return err;
}

export const isAuthExpired = (err) => !!err && err.code === "auth_expired";

function normalizeUnauthorizedError(error, path, headers) {
  if (Number(error?.status) !== 401) return error;

  // 管理员请求可能同时携带老师 Bearer token；管理员口令校验失败
  // 只代表运营解锁失败，不能据此清除整站登录态。
  if (hasAdminCredentials(headers)) return adminAuthError();

  const authorization = headerValue(headers, "Authorization");
  const pathname = String(path || "").split("?")[0];
  if (pathname === "/api/auth/me" || /^Bearer\s+/i.test(authorization)) {
    return authExpiredError();
  }

  return error;
}

async function request(path, {
  method = "GET", params, body, headers = {}, blob = false, noAuth = false,
} = {}) {
  void noAuth;
  try {
    return await localRequest(path, { method, params, body, headers, blob });
  } catch (error) {
    throw normalizeUnauthorizedError(error, path, headers);
  }
}

export const get = (path, params, headers) => request(path, { params, headers });
export const post = (path, body, headers) => request(path, { method: "POST", body, headers });
export const put = (path, body, headers) => request(path, { method: "PUT", body, headers });
export const patch = (path, body, headers) => request(path, { method: "PATCH", body, headers });
export const del = (path, headers) => request(path, { method: "DELETE", headers });

// Local single-user state backup.
export const getClientState = () => get("/api/client_state");
export const saveClientState = (state) => post("/api/client_state", state);

// ------------------------------------------------------------------ 题库
export const topics = () => get("/api/topics");
export const examPapers = () => get("/api/exam-papers");
export const examPaperQuestions = (year, paper) =>
  get("/api/exam-papers/questions", { year, paper });
export const questions = (params) => get("/api/questions", params);
export const question = (id, headers) => get(`/api/questions/${id}`, undefined, headers);
export const similarQuestions = (id, limit = 0) =>
  get(`/api/questions/${id}/similar`, { limit });
export const hideQuestion = (id, userId) => post(`/api/questions/${id}/hide`, { user_id: userId });
export const unhideQuestion = (id, userId) => post(`/api/questions/${id}/unhide`, { user_id: userId });
export const reportKp = (id, userId, note = "") => post(`/api/questions/${id}/report_kp`, { user_id: userId, note });
export const seedStatus = () => get("/api/seed/status");

// ------------------------------------------------------------------ 学习
export const submitAttempt = (data) => post("/api/attempts", data);
export const markViewed = (attemptId, userId) => post(`/api/attempts/${attemptId}/viewed`, { user_id: userId });
export const profile = (userId) => get("/api/profile", { user_id: userId });
export const myAttempts = () => get("/api/me/attempts");
export const qbankUploadAttempts = () => get("/api/qbank/upload_attempts");
export const wrongbook = (userId, page = 1, size = 20) =>
  get("/api/wrongbook", { user_id: userId, page, size });
export const dismissWrongbook = (qid, userId) =>
  request(`/api/wrongbook/${qid}`, { method: "DELETE", params: { user_id: userId } });
export const dismissWrongbookBatch = (ids, userId) =>
  post("/api/wrongbook/dismiss", { user_id: userId, ids });
export const favorites = (userId, page = 1, size = 20) =>
  get("/api/favorites", { user_id: userId, page, size });
export const addFavorite = (qid, userId) =>
  post(`/api/favorites/${qid}`, { user_id: userId });
export const addFavoritesBatch = (ids, userId) =>
  post("/api/favorites/add", { user_id: userId, ids });
export const removeFavorite = (qid, userId) =>
  request(`/api/favorites/${qid}`, { method: "DELETE", params: { user_id: userId } });
export const removeFavoritesBatch = (ids, userId) =>
  post("/api/favorites/remove", { user_id: userId, ids });
export const recommend = (userId, n) => get("/api/recommend", { user_id: userId, n });
export const savePracticeReasons = (userId, items) =>
  post("/api/practice/reasons", { user_id: userId, items });
export const diagnostic = (userId) => get("/api/diagnostic", { user_id: userId });
export const submitDiagnostic = (userId, answers) =>
  post("/api/diagnostic/submit", { user_id: userId, answers });
export const exportPdf = (payload) => request("/api/export/pdf", { method: "POST", body: payload, blob: true });

// 排行榜直接读取云端每日快照。Render 冷启动可能需要 30–60 秒，
// 因此沿用现有云端地址配置，并给请求留足 60 秒。
export const LEADERBOARD_TIMEOUT_MS = 60000;
export async function leaderboard(classCode, deviceUuid) {
  const normalizedClassCode = String(classCode ?? "").trim().toUpperCase();

  const query = new URLSearchParams({ limit: "20" });
  if (normalizedClassCode) query.set("class_code", normalizedClassCode);
  const normalizedDeviceUuid = String(deviceUuid ?? "").trim();
  if (normalizedDeviceUuid) query.set("device_uuid", normalizedDeviceUuid);

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), LEADERBOARD_TIMEOUT_MS)
    : null;
  try {
    const response = await fetch(
      `${teacherCloudAddress()}/api/leaderboard?${query.toString()}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        cache: "no-store",
        signal: controller?.signal,
      },
    );
    const data = await syncJson(response);
    if (!response.ok) {
      const err = new Error(apiError(data, response.status));
      err.status = response.status;
      throw err;
    }
    return data;
  } catch (error) {
    if (error?.name === "AbortError") {
      const err = new Error("排行榜请求超时");
      err.code = "cloud_timeout";
      throw err;
    }
    throw error;
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

// ------------------------------------------------------------------ AI
const aiHeaders = (key, base, model) => {
  const h = {};
  if (key) h["X-LLM-Key"] = key;
  if (base) h["X-LLM-Base"] = base;
  if (model) h["X-LLM-Model"] = model;
  return h;
};
const teacherAiHeaders = (token, key, base, model) => ({
  ...(token ? { Authorization: `Bearer ${token}` } : {}),
  ...aiHeaders(key, base, model),
});
export const aiExplain = (qid, level, key, base, model, thinking = false, web = false) =>
  post(
    "/api/ai/explain",
    { question_id: qid, hint_level: level, thinking, web },
    aiHeaders(key, base, model),
  );
export const aiFollowup = (
  qid, history, question, key, base, model, thinking = false, web = false,
) =>
  post(
    "/api/ai/followup",
    { question_id: qid, history, question, thinking, web },
    aiHeaders(key, base, model),
  );
export const aiRecommend = (
  candidates, summary, want, key, base, model, thinking = false,
) =>
  post(
    "/api/ai/recommend",
    { candidates, profile_summary: summary, want, thinking },
    aiHeaders(key, base, model),
  );
export const aiExamPaper = (request, timeBudgetMinutes, key, base, model) =>
  post(
    "/api/ai/exam-paper",
    { request, time_budget_minutes: timeBudgetMinutes },
    aiHeaders(key, base, model),
  );
export const aiProfileText = (userId, key, base, model, thinking = false) =>
  post(
    "/api/ai/profile_text",
    { user_id: userId, thinking },
    aiHeaders(key, base, model),
  );
export const aiPing = (key, base, model) =>
  post("/api/ai/ping", {}, aiHeaders(key, base, model));   // Key 只走请求头
export const aiReviewAnalysis = (
  classCode, force, key, base, model, thinking = false, web = false,
) =>
  post(
    "/api/ai/review_analysis",
    { class_code: classCode, force: force ? 1 : 0, thinking, web },
    aiHeaders(key, base, model),
  );
export const aiReviewQuestion = (
  classCode, qid, force, key, base, model, token, thinking = false, web = false,
) =>
  post(
    "/api/ai/review_question",
    { class_code: classCode, qid, force: force ? 1 : 0, thinking, web },
    teacherAiHeaders(token, key, base, model),
  );
export const aiReviewFollowup = (
  classCode, question, history, analysis, key, base, model, token,
  thinking = false, web = false,
) =>
  post(
    "/api/ai/review_followup",
    { class_code: classCode, question, history, analysis, thinking, web },
    teacherAiHeaders(token, key, base, model),
  );

// ------------------------------------------------------------------ 账号
export const register = (nickname, password, classCode) =>
  request("/api/auth/register", {
    method: "POST", body: { nickname, password, class_code: classCode || null }, noAuth: true,
  });
export const login = async (nickname, password) => {
  try {
    return await loginLocalUser(nickname, password);
  } catch (error) {
    if (error?.code !== "local_user_not_found") throw error;
    return loginCloudTeacher(nickname, password, teacherCloudAddress());
  }
};
export const logout = () => post("/api/auth/logout", {});
export const me = async (token) => {
  try {
    return isCloudTeacherToken(token)
      ? await getCloudTeacherProfile(token, teacherCloudAddress())
      : await get("/api/auth/me", null, { Authorization: `Bearer ${token}` });
  } catch (error) {
    if (
      Number(error?.status) === 401
      && isCloudTeacherToken(token)
    ) {
      throw authExpiredError();
    }
    throw error;
  }
};
export const teacherClasses = (token) => get("/api/teacher/classes", null, { Authorization: `Bearer ${token}` });
export const createClass = (name, token) =>
  post("/api/teacher/classes", { name }, { Authorization: `Bearer ${token}` });
export const teacherClassImpact = (code, token) =>
  get(`/api/teacher/classes/${encodeURIComponent(code)}/impact`, null, {
    Authorization: `Bearer ${token}`,
  });
export const deleteTeacherClass = (code, token) =>
  del(`/api/teacher/classes/${encodeURIComponent(code)}`, {
    Authorization: `Bearer ${token}`,
  });
export const teacherOverview = (code, token) =>
  get("/api/teacher/overview", { class_code: code }, { Authorization: `Bearer ${token}` });
export const teacherReview = (code, token) =>
  get("/api/teacher/review", { class_code: code }, { Authorization: `Bearer ${token}` });
export const teacherReviewArchive = (code, qids, token, reason = "") =>
  post(
    "/api/teacher/review/archive",
    { class_code: code, qids, reason },
    { Authorization: `Bearer ${token}` },
  );
export const teacherReviewUnarchive = (code, qids, token) =>
  post(
    "/api/teacher/review/unarchive",
    { class_code: code, qids },
    { Authorization: `Bearer ${token}` },
  );
export const teacherReviewArchived = (code, token) =>
  get(
    "/api/teacher/review/archived",
    { class_code: code },
    { Authorization: `Bearer ${token}` },
  );
export const teacherRoster = (code, token) =>
  get("/api/teacher/roster", { class_code: code }, { Authorization: `Bearer ${token}` });
export const teacherRosterParse = async (file, code, token, options = {}) =>
  localMultipart("/api/teacher/roster/parse", file, { code, token, ...options });
export const teacherRosterImport = (code, tokenFromParse, token, skippedLines = []) =>
  post("/api/teacher/roster/import", {
    class_code: code,
    token_from_parse: tokenFromParse,
    skipped_lines: skippedLines,
  }, { Authorization: `Bearer ${token}` });
export const teacherRosterTemplate = (token, format = "csv") =>
  request("/api/teacher/roster/template", {
    blob: true,
    params: { format },
    headers: { Authorization: `Bearer ${token}` },
  });
export const teacherRosterAdd = (code, studentNo, realName, token) =>
  post("/api/teacher/roster", {
    class_code: code,
    student_no: studentNo,
    real_name: realName,
  }, { Authorization: `Bearer ${token}` });
export const teacherRosterBulkDelete = (code, studentNos, token) =>
  post("/api/teacher/roster/bulk_delete", {
    class_code: code,
    student_nos: studentNos,
  }, { Authorization: `Bearer ${token}` });
export const teacherRosterUpdate = (oldStudentNo, code, studentNo, realName, token) =>
  request(`/api/teacher/roster/${encodeURIComponent(oldStudentNo)}`, {
    method: "PATCH",
    body: {
      class_code: code,
      student_no: studentNo,
      real_name: realName,
    },
    headers: { Authorization: `Bearer ${token}` },
  });
export const teacherRosterDelete = (studentNo, code, token) =>
  request(`/api/teacher/roster/${encodeURIComponent(studentNo)}`, {
    method: "DELETE",
    params: { class_code: code },
    headers: { Authorization: `Bearer ${token}` },
  });
export const cloudWarmup = () => post("/api/teacher/cloud_warmup", {});

export const teacherCloudSync = (payload, token) =>
  post("/api/teacher/cloud_sync", payload, {
    Authorization: `Bearer ${token}`,
  });
export const teacherCloudDelete = (payload, token) =>
  post("/api/teacher/cloud_delete", payload, {
    Authorization: `Bearer ${token}`,
  });
export const teacherCloudProbe = (payload, token) =>
  post("/api/teacher/cloud_probe", payload, {
    Authorization: `Bearer ${token}`,
  });
export const teacherCloudResetSecret = (payload, token) =>
  post("/api/teacher/cloud_reset_secret", payload, {
    Authorization: `Bearer ${token}`,
  });
export const getMasterySettings = () => get("/api/settings/mastery");
export const updateMasterySettings = (halfLifeDays) =>
  put("/api/settings/mastery", { half_life_days: halfLifeDays });

// ------------------------------------------------------------------ 跨设备提交
export const DEFAULT_SYNC_ADDRESS = "https://gaoshu-cloud.onrender.com";

export function normalizeSyncAddress(value) {
  let address = String(value || "").trim();
  if (!address) return "";
  if (!/^https?:\/\//i.test(address)) address = `http://${address}`;
  return address.replace(/\/+$/, "");
}

function teacherCloudAddress() {
  return normalizeSyncAddress(
    getStudentQbankSettings().address || DEFAULT_SYNC_ADDRESS,
  );
}

export function buildCloudBoardUrl(base, classCode, adminSecret, userId = 3) {
  const root = normalizeSyncAddress(base);
  const localOrigin = typeof window !== "undefined" ? window.location.origin : "";
  return `${root}/teacher?cc=${encodeURIComponent(String(classCode || ""))}`
    + `&pw=${encodeURIComponent(String(adminSecret || ""))}`
    + `&local=${encodeURIComponent(localOrigin)}`
    + `&uid=${encodeURIComponent(String(userId || 3))}`;
}

function syncEndpoint(address, path) {
  const base = normalizeSyncAddress(address);
  if (!base) throw new Error("先填写老师地址");
  try {
    return new URL(path, `${base}/`).toString();
  } catch (e) {
    throw new Error("老师地址格式不对，请填 http://老师电脑IP:8020");
  }
}

async function syncFetch(address, path, options = {}, timeout = 7000) {
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller
    ? window.setTimeout(() => controller.abort(), timeout)
    : null;
  try {
    return await fetch(syncEndpoint(address, path), {
      ...options,
      signal: controller?.signal,
      credentials: "omit",
    });
  } catch (e) {
    if (e?.name === "AbortError") {
      throw new Error("连接超时，请检查老师地址和网络连接");
    }
    throw new Error("拒绝连接，请确认老师端服务已启动");
  } finally {
    if (timer !== null) window.clearTimeout(timer);
  }
}

async function syncJson(response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch (e) {
    return { detail: text };
  }
}

export async function syncPing(address) {
  let pingData = null;
  try {
    const response = await syncFetch(address, "/api/sync/ping", { method: "GET" });
    pingData = await syncJson(response);
    if (response.ok && pingData?.ok === true && pingData?.app === "gaoshu") {
      return pingData;
    }
  } catch (e) {
    // 云端没有本地同步探针时继续尝试健康检查。
  }

  try {
    const response = await syncFetch(address, "/api/health", { method: "GET" });
    const data = await syncJson(response);
    if (data?.db === "down") {
      throw new Error("云端还没连上，稍等一会儿再试（刚启动要等 30 秒左右）");
    }
    if (response.ok && data?.ok === true) return data;
  } catch (e) {
    if (e?.message === "云端还没连上，稍等一会儿再试（刚启动要等 30 秒左右）") {
      throw e;
    }
  }
  throw new Error("这个地址打不开，请核对老师给的网址");
}

export async function syncReceive(address, payload, secret) {
  const headers = { ...JSON_HEADERS };
  if (secret) headers["X-Class-Secret"] = secret;
  const response = await syncFetch(address, "/api/sync/receive", {
    method: "POST",
    headers,
    body: JSON.stringify(payload),
  }, 30000);
  const data = await syncJson(response);
  if (!response.ok) {
    const err = new Error(apiError(data, response.status));
    err.status = response.status;
    throw err;
  }
  return data;
}

// ------------------------------------------------------------------ 运营
async function adminMultipart(path, file, token, llm = null, formFields = {}) {
  return localMultipart(path, file, { token, llm, formFields });
}

async function mybankMultipart(path, file, llm = null) {
  return localMultipart(path, file, { llm });
}

export const mybankQuestions = () => get("/api/mybank/questions");
export const mybankImportPreview = (file, llm = null) =>
  mybankMultipart("/api/mybank/import/preview", file, llm);
export const mybankImportCommit = (payload) =>
  post("/api/mybank/import/commit", payload);
export const mybankDelete = (qids) => post("/api/mybank/delete", { qids });
export const mybankUndoBatch = (batchId) =>
  post("/api/mybank/undo_batch", { batch_id: batchId });

export const adminImport = (file, token) => adminMultipart("/api/admin/import", file, token);
export const adminImportPreview = (file, token, llm = null) =>
  adminMultipart("/api/admin/import/preview", file, token, llm);
export const adminImportPreviewByToken = (previewToken, token) =>
  get(
    `/api/admin/import/preview/${encodeURIComponent(previewToken)}`,
    undefined,
    adminTokenHeaders(token),
  );
export const adminReloadImportPreview = (previewToken, token) =>
  post(
    `/api/admin/import/preview/${encodeURIComponent(previewToken)}/reload`,
    undefined,
    adminTokenHeaders(token),
  );
export const adminSaveImportPreview = (previewToken, payload, token) =>
  put(
    `/api/admin/import/preview/${encodeURIComponent(previewToken)}`,
    payload,
    adminTokenHeaders(token),
  );
export const adminImportPdfPreview = (file, token, llm = null) =>
  adminMultipart("/api/admin/import/pdf/preview", file, token, llm);
export const adminImportScanPreview = (file, token, llm = null, pages = "", limit = 10) =>
  adminMultipart("/api/admin/import/scan/preview", file, token, llm, { pages, limit });
export const adminImportScanStatus = (job, token) =>
  get("/api/admin/import/scan/status", { job }, adminTokenHeaders(token));
export const adminImportScanCancel = (job, token) =>
  request("/api/admin/import/scan/job", {
    method: "DELETE",
    params: { job },
    headers: adminTokenHeaders(token),
  });
export const adminAutolevel = (items, token, llm = null, previewToken = "") =>
  post("/api/admin/autolevel", { items, token: previewToken }, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const adminAutokp = (items, token, llm = null, previewToken = "") =>
  post("/api/admin/autokp", { items, token: previewToken }, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const adminFormatOne = (payload, token) =>
  post("/api/admin/format/one", payload, adminTokenHeaders(token));
export const adminGenerateSolutions = (items, token, llm = null, previewToken = "") =>
  post("/api/admin/solution/gen", { items, token: previewToken }, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const adminFillAnswers = (items, token, llm = null, previewToken = "") =>
  post("/api/admin/answer/fill", { items, token: previewToken }, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const adminFixLatex = (items, token, llm = null, previewToken = "") =>
  post("/api/admin/latex/fix", { items, token: previewToken }, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const adminImportCommit = (payload, token) =>
  post("/api/admin/import/commit", payload, adminTokenHeaders(token));
export const adminImportUndo = (batchId, token) =>
  post("/api/admin/import/undo", { batch_id: batchId }, adminTokenHeaders(token));
export const adminRotateToken = (oldToken, newToken, token) =>
  post("/api/admin/token/rotate", {
    old_token: oldToken,
    new_token: newToken,
  }, adminTokenHeaders(token));

export async function adminExport(fmt, token) {
  void token;
  return localAdminExport(fmt);
}

export const adminQueue = (token) => get("/api/admin/queue", null, adminTokenHeaders(token));
export const retrySeed = (token) => post("/api/admin/seed/retry", {}, adminTokenHeaders(token));
export const adminDeleted = (token) => get("/api/admin/deleted", null, adminTokenHeaders(token));
export const adminRejected = (token) => get("/api/admin/rejected", null, adminTokenHeaders(token));
export const adminFormulaDelimiterPreview = (ids, token) =>
  post("/api/admin/formula-delimiters/preview", { ids }, adminTokenHeaders(token));
export const adminFormulaDelimiterRepair = (payload, token) =>
  post("/api/admin/formula-delimiters/repair", payload, adminTokenHeaders(token));
export const adminFormulaChecked = (questionId, checked, token) =>
  post("/api/admin/formula_checked", { question_id: questionId, checked: !!checked }, adminTokenHeaders(token));
export const adminReview = (payload, token) =>
  post("/api/admin/review", payload, adminTokenHeaders(token));
export const adminReports = (rid, token) =>
  post(`/api/admin/reports/${rid}/handled`, {}, adminTokenHeaders(token));
export const listTeacherAccounts = (adminSecret) =>
  listCloudTeacherAccounts(cloudAdminAddress(), adminSecret);
export const createCloudTeacher = (nickname, password, adminSecret) =>
  createCloudTeacherAccount(cloudAdminAddress(), adminSecret, nickname, password);
// 保留旧导出名，调用方升级时不会误落到本地建号接口。
export const createTeacher = createCloudTeacher;
export const disableCloudTeacher = (id, adminSecret) =>
  disableCloudTeacherAccount(cloudAdminAddress(), adminSecret, id);
export const bulkUpdate = (payload, token) =>
  post("/api/admin/bulk_update", payload, adminTokenHeaders(token));
export const autotag = (payload, token, llm = null) =>
  post("/api/admin/autotag", payload, {
    ...adminTokenHeaders(token),
    ...aiHeaders(llm?.key, llm?.base, llm?.model),
  });
export const bulkPass = (items, token) =>
  post("/api/admin/bulk_pass", { items }, adminTokenHeaders(token));

export const editorHeaders = (adminToken, authToken) => {
  const h = { ...adminTokenHeaders(adminToken) };
  if (authToken) h.Authorization = `Bearer ${authToken}`;
  return h;
};
export const patchQuestion = (id, payload, headers) => patch(`/api/questions/${id}`, payload, headers);
export const offlineQuestion = (id, headers) => post(`/api/questions/${id}/offline`, {}, headers);
export const restoreQuestion = (id, headers) => post(`/api/questions/${id}/restore`, {}, headers);
export const softDeleteQuestion = (id, headers) => post(`/api/questions/${id}/delete`, {}, headers);
export const undeleteQuestion = (id, headers) => post(`/api/questions/${id}/undelete`, {}, headers);
export const hardDeleteQuestion = (id, headers) =>
  request(`/api/questions/${id}`, { method: "DELETE", params: { hard: 1 }, headers });
export const editLogs = (id, headers) => get(`/api/questions/${id}/edit_log`, null, headers);
export const rollbackQuestion = (id, logId, headers) =>
  post(`/api/questions/${id}/rollback`, { log_id: logId }, headers);
export const createQuestion = (payload, headers) => post("/api/questions", payload, headers);

// ------------------------------------------------------------------ 题库提交与更新
const QBANK_SYNC_BATCH_SIZE = 5000;
const QBANK_CHANGE_PAGE_LIMIT = 500;
const QBANK_CHANGE_MAX_PAGES = 5;
// 云端数据库在 Render + Neon 新加坡，单请求实测需要 20–30 秒；
// 超时留到 60 秒，避免慢响应被误判为“没有新改动”。
const QBANK_CLOUD_TIMEOUT = 60000;
const teacherTokenCache = new Map();

function qbankAttemptId(item) {
  const raw = item?.id ?? item?.attempt_id ?? 0;
  const value = Number(raw);
  return Number.isFinite(value) ? value : 0;
}

function qbankAttemptIds(items) {
  return (Array.isArray(items) ? items : [])
    .map(qbankAttemptId)
    .filter((value) => value > 0);
}

export function countQbankPendingAttempts(items, lastAttemptId = 0) {
  const cursor = Number(lastAttemptId) || 0;
  return qbankAttemptIds(items).filter((id) => id > cursor).length;
}

export function maxQbankAttemptId(items) {
  const ids = qbankAttemptIds(items);
  return ids.length ? Math.max(...ids) : 0;
}

export const recentImports = ({ days = 30, classCode = "" } = {}) => {
  const code = String(classCode || "").trim().toUpperCase();
  const q = new URLSearchParams({ days: String(days) });
  if (code) q.set("class_code", code);
  return get(`/api/teacher/recent_imports?${q.toString()}`);
};

export const publishSelected = (payload) =>
  post("/api/qbank/publish_now", payload);

export const unpublishSelected = (payload) =>
  post("/api/teacher/unpublish_selected", payload);

export const qbankPending = (classCode) => {
  const code = String(classCode || "").trim().toUpperCase();
  return get(`/api/qbank/pending${code ? `?class_code=${encodeURIComponent(code)}` : ""}`);
};
export const qbankPublishNow = (payload) => post("/api/qbank/publish_now", payload);
// 发布到所有人：走云端管理员通道，不需要班级码
export const qbankPublishGlobal = (payload) => post("/api/qbank/publish_global", payload);
export const qbankApply = (payload) => post("/api/qbank/apply", payload);
export const qbankStatus = () => get("/api/qbank/status");
export const qbankVersion = () => get("/api/qbank/version");
export const qbankSwitchClass = (classCode, token) =>
  post(
    "/api/qbank/switch_class",
    { class_code: String(classCode || "") },
    token ? { Authorization: `Bearer ${encodeToken(token)}` } : undefined,
  );
export const qbankApplyGlobal = (changes, seq, token) =>
  post(
    "/api/qbank/apply_global",
    { changes, seq },
    token ? { Authorization: `Bearer ${encodeToken(token)}` } : undefined,
  );
export const qbankMyReports = (userId) =>
  get("/api/qbank/my_reports", { user_id: userId });

function qbankCloudQuery(address, path, className, extra = {}, timeout = QBANK_CLOUD_TIMEOUT) {
  const query = new URLSearchParams();
  Object.entries(extra).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      query.append(key, String(value));
    }
  });
  const suffix = query.toString();
  return syncFetch(address, `${path}${suffix ? `?${suffix}` : ""}`, {
    method: "GET",
    headers: className ? { "X-Class-Secret": className } : {},
  }, timeout);
}

async function qbankCloudJson(address, path, className, extra = {}, timeout = QBANK_CLOUD_TIMEOUT) {
  const response = await qbankCloudQuery(address, path, className, extra, timeout);
  const data = await syncJson(response);
  if (!response.ok) {
    const err = new Error(apiError(data, response.status));
    err.status = response.status;
    throw err;
  }
  return data;
}

export const cloudQbankSeq = (address, classCode, secret) => {
  void address;
  void classCode;
  void secret;
  return Promise.resolve({ seq: 0, updated_at: "" });
};

export const cloudQbankChanges = (address, classCode, secret, since, limit = QBANK_CHANGE_PAGE_LIMIT) => {
  void address;
  void classCode;
  void secret;
  void limit;
  return Promise.resolve({ seq: Number(since) || 0, changes: [], has_more: false });
};

export async function cloudQbankGlobalSeq(address) {
  try {
    const data = await qbankCloudJson(
      address,
      "/api/qbank/global_seq",
      "",
      {},
      QBANK_CLOUD_TIMEOUT,
    );
    return { seq: Number(data?.seq) || 0 };
  } catch (err) {
    return { seq: 0 };
  }
}

export async function cloudQbankGlobalChanges(address, since) {
  try {
    const data = await qbankCloudJson(
      address,
      "/api/qbank/global_changes",
      "",
      { since, limit: QBANK_CHANGE_PAGE_LIMIT },
      QBANK_CLOUD_TIMEOUT,
    );
    return {
      seq: Number(data?.seq) || 0,
      items: Array.isArray(data?.items) ? data.items : [],
    };
  } catch (err) {
    return { seq: 0, items: [] };
  }
}

function teacherCacheKey(address, classCode) {
  return `${normalizeSyncAddress(address)}|${String(classCode || "").trim().toUpperCase()}`;
}

async function requestTeacherToken(address, classCode, secret, force = false) {
  const key = teacherCacheKey(address, classCode);
  if (!force && teacherTokenCache.has(key)) return teacherTokenCache.get(key);
  const response = await syncFetch(address, "/api/teacher/enter", {
    method: "POST",
    headers: { ...JSON_HEADERS },
    body: JSON.stringify({ class_code: classCode, secret }),
  }, 20000);
  const data = await syncJson(response);
  if (!response.ok || !data?.token) {
    const err = new Error(apiError(data, response.status));
    err.status = response.status;
    throw err;
  }
  teacherTokenCache.set(key, data.token);
  return data.token;
}

async function teacherCloudGet(address, path, classCode, token) {
  const response = await syncFetch(
    address,
    `${path}?class_code=${encodeURIComponent(classCode)}`,
    {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
    },
    20000,
  );
  const data = await syncJson(response);
  if (!response.ok) {
    const err = new Error(apiError(data, response.status));
    err.status = response.status;
    throw err;
  }
  return data;
}

async function teacherCloudPost(address, path, token, body) {
  const response = await syncFetch(address, path, {
    method: "POST",
    headers: {
      ...JSON_HEADERS,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(body),
  }, 20000);
  const data = await syncJson(response);
  if (!response.ok) {
    const err = new Error(apiError(data, response.status));
    err.status = response.status;
    throw err;
  }
  return data;
}

export async function cloudTeacherReports(address, classCode, secret) {
  void address;
  void classCode;
  void secret;
  return { items: [], pending: 0 };
}

export async function cloudTeacherReportsHandled(address, classCode, secret, ids) {
  void address;
  void classCode;
  void secret;
  void ids;
  return { ok: true, updated: 0 };
}

export async function getQbankUpdateInfo({ address, classCode, secret }) {
  void address;
  void classCode;
  void secret;
  return {
    ok: true,
    silent: true,
    hasUpdate: false,
    count: 0,
    classCount: 0,
    globalCount: 0,
    needsSwitch: false,
    remoteClassSeq: 0,
    appliedClassSeq: 0,
    remoteGlobalSeq: 0,
    appliedGlobalSeq: 0,
    updatedAt: "",
  };
}

export async function applyQbankUpdates({
  address, classCode, secret, userId, token, onUpdated,
}) {
  void address;
  void classCode;
  void secret;
  void userId;
  void token;
  void onUpdated;
  return {
    ok: true,
    updated: 0,
    classUpdated: 0,
    globalUpdated: 0,
    failed: 0,
    switched: false,
    restored: 0,
    classSeq: 0,
    globalSeq: 0,
    seq: 0,
    remoteSeq: 0,
    updatedAt: "",
    local: true,
  };
}

// 学生报的 5 类原因存在 note 里，这里翻回云端认识的 kind
function qbankReportKind(note) {
  const text = String(note || "");
  if (text.includes("知识点")) return "kp_wrong";
  if (text.includes("答案")) return "answer_wrong";
  if (text.includes("题干")) return "stem_broken";
  if (text.includes("配图") || text.includes("图")) return "image_wrong";
  return "other";
}

export async function submitQbankRecords({
  userId, address, classCode, secret, deviceUuid, nickname, studentNo, realName,
  personal = false, lastSubmitAttemptId = 0, token, onSubmitted,
}) {
  if (!userId || !address) {
    throw new Error("先配好同步地址再提交");
  }
  if (!personal && (!classCode || !secret)) {
    throw new Error("先配好班级再提交");
  }
  const [attemptResult, reportResult] = await Promise.all([
    qbankUploadAttempts(),
    qbankMyReports(userId),
  ]);
  const attempts = Array.isArray(attemptResult?.items) ? attemptResult.items : [];
  const reports = (Array.isArray(reportResult?.items) ? reportResult.items : [])
    .map((item) => ({
      qid: String(item?.qid || ""),
      kind: qbankReportKind(item?.note),
      note: String(item?.note || ""),
      created_at: String(item?.created_at || ""),
    }))
    .filter((item) => item.qid);
  const submittedCount = countQbankPendingAttempts(attempts, lastSubmitAttemptId);
  const maxAttemptId = maxQbankAttemptId(attempts);
  const chunks = [];
  for (let index = 0; index < attempts.length; index += QBANK_SYNC_BATCH_SIZE) {
    chunks.push(attempts.slice(index, index + QBANK_SYNC_BATCH_SIZE));
  }
  if (chunks.length === 0) chunks.push([]);

  for (let index = 0; index < chunks.length; index += 1) {
    await syncReceive(address, {
      class_code: personal ? "" : classCode,
      device_uuid: deviceUuid,
      nickname,
      app_version: "1.0",
      student_no: studentNo,
      real_name: realName,
      attempts: chunks[index],
      ...(index === 0 ? { reports } : {}),
    }, personal ? "" : secret);
  }

  await onSubmitted?.({
    maxAttemptId,
    submittedCount,
    attemptCount: attempts.length,
    reportCount: reports.length,
  });
  const update = personal
    ? null
    : await applyQbankUpdates({
        address,
        classCode,
        secret,
        userId,
        token,
        onUpdated: null,
      });
  return {
    ok: true,
    submittedCount,
    maxAttemptId,
    attemptCount: attempts.length,
    reportCount: reports.length,
    update,
  };
}
