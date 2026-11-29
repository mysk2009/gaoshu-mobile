import {
  getAllMeta,
  getAttempts,
  getMasteryMap,
  replaceStudentArchive,
} from "./localdb.js";
import { getUser, setUser } from "./store.js";

export const ARCHIVE_FORMAT = "gaoshu.student.archive";
export const ARCHIVE_VERSION = 1;

const LEARNER_META_PREFIXES = [
  "favorites:",
  "hidden:",
  "wrongbookDismissed:",
  "practiceReasons:",
  "diagnosticSubmitted:",
  "diag:",
  "half_life:",
];

function text(value) {
  return String(value ?? "").trim();
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value ?? null));
}

function metaValue(metaRows, key, fallback) {
  const record = asArray(metaRows).find((item) => item?.key === key);
  return record ? record.value : fallback;
}

function attemptQuestionId(attempt) {
  return text(attempt?.question_id ?? attempt?.questionId);
}

function attemptCreatedAt(attempt) {
  return text(attempt?.created_at ?? attempt?.createdAt);
}

function isLearnerMetaKey(key) {
  const name = text(key);
  return name === "hiddenQuestionIds"
    || name === "currentPracticePlan"
    || LEARNER_META_PREFIXES.some((prefix) => name.startsWith(prefix));
}

function wrongbookSnapshot(attempts) {
  const byQuestion = new Map();
  for (const attempt of attempts) {
    const questionId = attemptQuestionId(attempt);
    if (!questionId) continue;
    const current = byQuestion.get(questionId) || {
      questionId,
      wrongCount: 0,
      lastWrongAt: "",
      latestResult: "",
      latestResultAt: "",
    };
    const createdAt = attemptCreatedAt(attempt);
    if (createdAt >= current.latestResultAt) {
      current.latestResult = text(attempt.result);
      current.latestResultAt = createdAt;
    }
    if (attempt.result === "wrong") {
      current.wrongCount += 1;
      if (createdAt > current.lastWrongAt) current.lastWrongAt = createdAt;
    }
    byQuestion.set(questionId, current);
  }
  return [...byQuestion.values()]
    .filter((item) => item.wrongCount > 0)
    .map(({ latestResultAt, ...item }) => ({
      ...item,
      resolved: item.latestResult === "right",
    }))
    .sort((left, right) =>
      String(right.lastWrongAt).localeCompare(String(left.lastWrongAt))
      || left.questionId.localeCompare(right.questionId, "zh-CN"));
}

function storedAccount(account, localUser) {
  const merged = { ...(localUser || {}), ...(account || {}) };
  const picked = {
    user_id: text(merged.user_id),
    nickname: text(merged.nickname),
    role: text(merged.role) || "student",
    class_code: merged.class_code ?? null,
  };
  if (merged.token) picked.token = String(merged.token);
  if (merged.password_hash) picked.password_hash = String(merged.password_hash);
  return picked;
}

export function buildStudentArchive({
  account,
  localUser = null,
  attempts = [],
  mastery = {},
  meta = [],
  exportedAt = new Date().toISOString(),
}) {
  const savedAccount = storedAccount(account, localUser);
  if (!savedAccount.user_id || !savedAccount.nickname) {
    throw new Error("当前账号信息不完整，无法导出档案");
  }

  const userId = savedAccount.user_id;
  const favorites = asArray(metaValue(meta, `favorites:${userId}`, []));
  const dismissedQuestionIds = asArray(
    metaValue(meta, `wrongbookDismissed:${userId}`, []),
  ).map(String);
  const practiceReasons = asArray(
    metaValue(meta, `practiceReasons:${userId}`, []),
  );
  const hiddenQuestionIds = asArray(
    metaValue(meta, `hidden:${userId}`, metaValue(meta, "hiddenQuestionIds", [])),
  ).map(String);
  const diagnosticQuestionIds = asArray(
    metaValue(meta, `diag:${userId}`, []),
  ).map(String);
  const diagnosticAttemptCount = asArray(attempts)
    .filter((attempt) => attempt?.source === "diagnostic").length;

  return {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    exportedAt: new Date(exportedAt).toISOString(),
    account: savedAccount,
    attempts: cloneJson(asArray(attempts)),
    mastery: cloneJson(mastery || {}),
    wrongbook: {
      entries: wrongbookSnapshot(asArray(attempts)),
      dismissedQuestionIds,
    },
    favorites: cloneJson(favorites),
    practiceReasons: cloneJson(practiceReasons),
    diagnostics: {
      submitted: Boolean(
        metaValue(meta, `diagnosticSubmitted:${userId}`, false),
      ),
      questionIds: diagnosticQuestionIds,
      attemptCount: diagnosticAttemptCount,
    },
    settings: {
      halfLifeDays: metaValue(meta, `half_life:${userId}`, null),
      hiddenQuestionIds,
    },
  };
}

export async function exportStudentArchive(account = getUser()) {
  const [attempts, mastery, meta] = await Promise.all([
    getAttempts(),
    getMasteryMap(),
    getAllMeta(),
  ]);
  const users = asArray(metaValue(meta, "localUsers", []));
  const localUser = users.find((item) =>
    String(item?.user_id || "") === String(account?.user_id || "")) || null;
  return buildStudentArchive({
    account,
    localUser,
    attempts,
    mastery,
    meta,
  });
}

function requireArray(archive, field, label) {
  if (!Array.isArray(archive[field])) {
    throw new Error(`档案格式不完整：${label}应为数组`);
  }
}

function requireObject(archive, field, label) {
  const value = archive[field];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`档案格式不完整：${label}应为对象`);
  }
}

export function parseStudentArchive(input) {
  let archive = input;
  if (typeof input === "string") {
    const source = input.trim();
    if (!source) throw new Error("请先粘贴档案内容或选择 JSON 文件");
    try {
      archive = JSON.parse(source);
    } catch {
      throw new Error("无法读取档案：内容不是有效的 JSON");
    }
  }
  if (!archive || typeof archive !== "object" || Array.isArray(archive)) {
    throw new Error("无法读取档案：JSON 顶层必须是对象");
  }
  if (archive.format !== ARCHIVE_FORMAT) {
    throw new Error("这不是高数学生档案：format 字段不正确");
  }
  if (archive.version === undefined || archive.version === null || archive.version === "") {
    throw new Error("档案缺少版本号，无法安全导入");
  }
  if (Number(archive.version) !== ARCHIVE_VERSION) {
    throw new Error(
      `档案版本 ${archive.version} 与当前版本 ${ARCHIVE_VERSION} 不兼容，请使用同版本应用导出的档案`,
    );
  }
  const exportedAt = new Date(archive.exportedAt);
  if (!archive.exportedAt || Number.isNaN(exportedAt.getTime())) {
    throw new Error("档案缺少有效的导出时间，无法安全导入");
  }
  requireObject(archive, "account", "账号信息");
  if (!text(archive.account.user_id) || !text(archive.account.nickname)) {
    throw new Error("档案格式不完整：账号缺少 user_id 或昵称");
  }
  requireArray(archive, "attempts", "作答记录");
  requireObject(archive, "mastery", "掌握度");
  requireObject(archive, "wrongbook", "错题本");
  requireArray(archive, "favorites", "收藏本");
  requireArray(archive, "practiceReasons", "练习原因记录");
  requireObject(archive, "diagnostics", "诊断记录");
  requireObject(archive, "settings", "学习设置");

  const attemptIds = new Set();
  for (const attempt of archive.attempts) {
    const id = Number(attempt?.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      throw new Error("档案里的作答记录缺少有效 ID");
    }
    if (attemptIds.has(id)) {
      throw new Error(`档案里的作答记录 ID ${id} 重复`);
    }
    attemptIds.add(id);
    if (!attemptQuestionId(attempt)) {
      throw new Error(`作答记录 ${id} 缺少题目 ID`);
    }
    if (!["right", "wrong"].includes(attempt.result)) {
      throw new Error(`作答记录 ${id} 的答题结果无效`);
    }
  }

  for (const [kp, value] of Object.entries(archive.mastery)) {
    const number = Number(value);
    if (!text(kp) || !Number.isFinite(number) || number < 0 || number > 1) {
      throw new Error(`档案里的掌握度记录 ${kp || "(空)"} 无效`);
    }
  }

  if (!Array.isArray(archive.wrongbook.entries)) {
    throw new Error("档案格式不完整：错题本条目应为数组");
  }
  if (!Array.isArray(archive.wrongbook.dismissedQuestionIds)) {
    throw new Error("档案格式不完整：错题本移出记录应为数组");
  }
  if (!Array.isArray(archive.diagnostics.questionIds)) {
    throw new Error("档案格式不完整：诊断题目记录应为数组");
  }
  if (!Array.isArray(archive.settings.hiddenQuestionIds)) {
    throw new Error("档案格式不完整：折叠题目记录应为数组");
  }
  return archive;
}

export function summarizeStudentArchive(archive) {
  return {
    nickname: text(archive.account?.nickname) || "未命名",
    attemptCount: asArray(archive.attempts).length,
    masteryCount: Object.keys(archive.mastery || {}).length,
    exportedAt: archive.exportedAt,
    version: Number(archive.version),
  };
}

export function prepareStudentArchiveRestore(archive, currentMeta = []) {
  const userId = text(archive.account.user_id);
  const currentUsers = asArray(metaValue(currentMeta, "localUsers", []));
  const matchingUser = currentUsers.find((item) =>
    String(item?.user_id || "") === userId
    || text(item?.nickname) === text(archive.account.nickname)) || null;
  const restoredAccount = storedAccount(archive.account, matchingUser);
  const storedUser = {
    user_id: restoredAccount.user_id,
    nickname: restoredAccount.nickname,
    role: restoredAccount.role,
    class_code: restoredAccount.class_code ?? null,
  };
  if (restoredAccount.password_hash) {
    storedUser.password_hash = restoredAccount.password_hash;
  }
  const nextUsers = currentUsers.filter((item) =>
    String(item?.user_id || "") !== userId
    && text(item?.nickname) !== restoredAccount.nickname);
  nextUsers.push(storedUser);

  const metaRecords = [
    { key: "localUsers", value: nextUsers },
    { key: `favorites:${userId}`, value: asArray(archive.favorites) },
    {
      key: `wrongbookDismissed:${userId}`,
      value: asArray(archive.wrongbook.dismissedQuestionIds).map(String),
    },
    { key: `practiceReasons:${userId}`, value: asArray(archive.practiceReasons) },
    {
      key: `diagnosticSubmitted:${userId}`,
      value: Boolean(archive.diagnostics.submitted),
    },
    {
      key: `diag:${userId}`,
      value: asArray(archive.diagnostics.questionIds).map(String),
    },
    {
      key: `hidden:${userId}`,
      value: asArray(archive.settings.hiddenQuestionIds).map(String),
    },
    { key: "hiddenQuestionIds", value: asArray(archive.settings.hiddenQuestionIds).map(String) },
  ];
  const halfLife = Number(archive.settings.halfLifeDays);
  if (archive.settings.halfLifeDays !== null
      && archive.settings.halfLifeDays !== undefined
      && Number.isFinite(halfLife)) {
    metaRecords.push({ key: `half_life:${userId}`, value: halfLife });
  }

  return {
    user: {
      user_id: restoredAccount.user_id,
      nickname: restoredAccount.nickname,
      role: restoredAccount.role,
      token: restoredAccount.token || `local-token-${restoredAccount.user_id}`,
    },
    attempts: asArray(archive.attempts).map((attempt) => ({
      ...cloneJson(attempt),
      id: Number(attempt.id),
    })),
    mastery: cloneJson(archive.mastery || {}),
    metaRecords,
    metaKeysToClear: asArray(currentMeta)
      .map((item) => text(item?.key))
      .filter(isLearnerMetaKey),
  };
}

export async function restoreStudentArchive(input) {
  const archive = parseStudentArchive(input);
  const currentMeta = await getAllMeta();
  const prepared = prepareStudentArchiveRestore(archive, currentMeta);
  const result = await replaceStudentArchive(prepared);
  setUser(prepared.user);
  return {
    ...result,
    user: prepared.user,
    summary: summarizeStudentArchive(archive),
  };
}

export function archiveFileName(account, exportedAt = new Date().toISOString()) {
  const nickname = text(account?.nickname)
    .replace(/[\\/:*?"<>|]/g, "-")
    .replace(/\s+/g, "-")
    || "学生";
  const day = new Date(exportedAt).toISOString().slice(0, 10);
  return `高数学习档案-${nickname}-${day}.json`;
}
