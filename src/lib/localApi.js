import {
  addAttempt,
  countQuestions,
  getAttempts,
  getMeta,
  getQuestions,
  installMemoryLibrary,
  mergeSeedQuestions,
  openDb,
  putQuestions,
  setMeta,
} from "./localdb.js";
import {
  applyDiagnostic,
  buildQuestionLookup,
  diagnosticIds,
  findAttemptQuestion,
  findQuestionByLegacyId,
  practicePlan,
  profileDetails,
  profileSummary,
  LOCAL_USER_ID,
  recalcMastery,
  userHalfLifeDays,
} from "./recommend.js";
import {
  CRISIS_INTERVENTION_PROMPT,
  CHAT_SCOPE_PROMPT,
  composeExamPaper,
  explainQuestion,
  followupQuestion,
  pickQuestions,
  readLlmConfig,
} from "./llm.js";
import { getUser } from "./store.js";
import knowledgePoints from "../data/knowledgePoints.json";

const USERS_KEY = "localUsers";
const FAVORITES_PREFIX = "favorites:";
const HIDDEN_PREFIX = "hidden:";
const DISMISSED_WRONG_PREFIX = "wrongbookDismissed:";
const REPORTS_KEY = "questionReports";
const PRACTICE_REASONS_PREFIX = "practiceReasons:";
const EDIT_LOGS_PREFIX = "editLogs:";
const CLASSES_KEY = "localClasses";
const ROSTER_PREFIX = "roster:";
const DIAGNOSTIC_SUBMITTED_PREFIX = "diagnosticSubmitted:";
const TRANSIENT_PREFIX = "__upload:";
const SEED_VERSION_KEY = "seedVersion";

let libraryPromise;
const transientUploads = new Map();

function text(value) {
  return String(value ?? "").trim();
}

function unauthorizedError(message) {
  const error = new Error(message);
  error.status = 401;
  error.code = "unauthorized";
  return error;
}

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function compareText(left, right) {
  const a = String(left ?? "");
  const b = String(right ?? "");
  return a < b ? -1 : a > b ? 1 : 0;
}

function localDateKey(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function parseJson(value, fallback) {
  if (typeof value !== "string") return value ?? fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function solutionSteps(value) {
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  if (value === null || value === undefined || value === "") return [];
  return [String(value)];
}

function normalizeQuestion(raw) {
  const options = parseJson(raw?.options, raw?.options ?? []);
  const relations = parseJson(raw?.kp_rel ?? raw?.tags, raw?.kp_rel ?? raw?.tags ?? []);
  const level = number(raw?.level, 0);
  const kpMain = text(raw?.kp_main ?? raw?.kp ?? raw?.knowledge_point);
  const knowledge = knowledgePoints[kpMain] || {};
  const chapter = text(knowledge.chapter) || text(raw?.chapter) || "未分类";
  return {
    ...raw,
    id: String(raw?.id ?? ""),
    stem: String(raw?.stem ?? raw?.question ?? ""),
    options: Array.isArray(options) ? options.map(String) : [],
    answer: String(raw?.answer ?? raw?.correct_answer ?? ""),
    solution: solutionSteps(raw?.solution),
    images: asArray(parseJson(raw?.images, raw?.images ?? [])).map(String).filter(Boolean),
    kp_main: kpMain,
    kp_rel: asArray(relations).map(String).filter(Boolean),
    level: Math.max(0, Math.min(5, level)),
    level_fit:
      raw?.level_fit === null || raw?.level_fit === undefined
        ? null
        : number(raw.level_fit, level),
    type: text(raw?.type) || "calc",
    source: text(raw?.source),
    exam_year:
      raw?.exam_year === null || raw?.exam_year === undefined || raw?.exam_year === ""
        ? null
        : number(raw.exam_year, 0),
    exam_type: text(raw?.exam_type),
    exam_org: text(raw?.exam_org),
    chapter,
    section: text(knowledge.section) || text(raw?.section) || chapter,
    origin: text(raw?.origin) || "official",
    origin_user: raw?.origin_user ?? null,
    proof_state: text(raw?.proof_state) || "rendered",
    deleted_at: raw?.deleted_at || null,
    created_at: text(raw?.created_at ?? raw?.createdAt) || "2026-01-01T00:00:00.000Z",
    updated_at:
      text(raw?.updated_at ?? raw?.updatedAt) ||
      text(raw?.created_at ?? raw?.createdAt) ||
      "2026-01-01T00:00:00.000Z",
  };
}

function isVisible(question) {
  return !question.deleted_at &&
    question.proof_state === "rendered" &&
    Boolean(question.kp_main);
}

function normalizeSeedVersion(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const version = text(value.version);
  const count = number(value.count, -1);
  if (!version || !Number.isInteger(count) || count <= 0) return null;
  const sha256 = text(value.sha256).toLowerCase();
  return {
    version,
    count,
    ...(sha256 ? { sha256 } : {}),
  };
}

function sameSeedVersion(localValue, remoteValue) {
  const local = normalizeSeedVersion(localValue);
  const remote = normalizeSeedVersion(remoteValue);
  if (!local || !remote) return false;
  if (local.version !== remote.version || local.count !== remote.count) return false;
  return (local.sha256 || "") === (remote.sha256 || "");
}

async function remoteSeedVersion() {
  try {
    const response = await fetch(`${import.meta.env.BASE_URL}seed-version.json`, {
      cache: "no-store",
    });
    if (!response.ok) return null;
    return normalizeSeedVersion(await response.json());
  } catch {
    return null;
  }
}

function bytesToHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

async function fetchSeedQuestions(seedVersion) {
  const cacheKey = seedVersion
    ? encodeURIComponent(
        seedVersion.sha256 || `${seedVersion.version}-${seedVersion.count}`,
      )
    : "";
  const response = await fetch(
    `${import.meta.env.BASE_URL}seed-questions.json${cacheKey ? `?v=${cacheKey}` : ""}`,
    { cache: "no-store" },
  );
  if (!response.ok) {
    throw new Error(`seed-questions.json HTTP ${response.status}`);
  }

  if (seedVersion?.sha256 && globalThis.crypto?.subtle) {
    const digest = await globalThis.crypto.subtle.digest(
      "SHA-256",
      await response.clone().arrayBuffer(),
    );
    if (bytesToHex(digest) !== seedVersion.sha256) {
      throw new Error("seed-questions.json SHA-256 mismatch");
    }
  }

  const seed = await response.json();
  if (!Array.isArray(seed) || !seed.length || (seedVersion && seed.length !== seedVersion.count)) {
    throw new Error("seed-questions.json count mismatch");
  }
  const ids = new Set(seed.map((item) => String(item?.id ?? "")).filter(Boolean));
  if (ids.size !== seed.length) {
    throw new Error("seed-questions.json contains missing or duplicate ids");
  }
  const questions = seed.map(normalizeQuestion).filter((item) => item.id && item.stem);
  if (questions.length !== seed.length) {
    throw new Error("seed-questions.json contains invalid questions");
  }
  return questions;
}

async function syncSeedLibrary(seedVersion) {
  const [storedVersion, storedCount] = await Promise.all([
    getMeta(SEED_VERSION_KEY),
    countQuestions(),
  ]);
  if (storedCount > 0) {
    if (!seedVersion) return { unchanged: true, count: storedCount };
    if (sameSeedVersion(storedVersion, seedVersion)) {
      const stored = await getQuestions();
      if (stored.length === storedCount && stored.every((question) => question?.id && question?.stem)) {
        return { ...seedVersion, unchanged: true, count: storedCount };
      }
    }
  }

  let questions
  try {
    questions = await fetchSeedQuestions(seedVersion);
  } catch (error) {
    if (storedCount > 0) {
      console.warn("[seed] update unavailable; keeping the working local library", error);
      return { unchanged: true, stale: true, count: storedCount };
    }
    throw error;
  }
  const metadata = seedVersion || {
    version: `recovered-${questions.length}`,
    count: questions.length,
  };
  const result = await mergeSeedQuestions(questions, metadata);
  console.info("[seed] merged", result, metadata);
  return result;
}

async function ensureLibrary() {
  if (!libraryPromise) {
    libraryPromise = (async () => {
      try {
        const seedVersion = await remoteSeedVersion();
        return await syncSeedLibrary(seedVersion);
      } catch (error) {
        libraryPromise = undefined;
        console.warn("[storage] local database recovery needed", error);
        try {
          const seedVersion = await remoteSeedVersion();
          const questions = await fetchSeedQuestions(seedVersion);
          const metadata = seedVersion || {
            version: `recovered-${questions.length}`,
            count: questions.length,
          };
          return await installMemoryLibrary(questions, metadata);
        } catch (fallbackError) {
          const unavailable = new Error(
            "题库暂时没能载入。请检查网络后点「重新载入」，不用清除浏览器数据。",
          );
          unavailable.code = "library_unavailable";
          unavailable.cause = fallbackError;
          throw unavailable;
        }
      }
    })();
  }
  return libraryPromise;
}

async function allQuestions() {
  await ensureLibrary();
  const rows = await getQuestions();
  const questions = rows.map(normalizeQuestion);
  if (!questions.length) {
    const unavailable = new Error(
      "题库暂时没能载入。请点「重新载入」，不用清除浏览器数据。",
    );
    unavailable.code = "library_unavailable";
    throw unavailable;
  }
  return questions;
}

async function getStoredArray(key) {
  const value = await getMeta(key);
  return Array.isArray(value) ? value : [];
}

async function storeArray(key, value) {
  await setMeta(key, asArray(value));
  return value;
}

async function favoriteIds(userId) {
  const rows = await getStoredArray(`${FAVORITES_PREFIX}${userId ?? "guest"}`);
  return new Set(
    rows
      .map((item) => String(item?.id ?? item ?? ""))
      .filter(Boolean),
  );
}

async function hiddenIds(userId) {
  const rows = await getStoredArray(`${HIDDEN_PREFIX}${userId ?? "guest"}`);
  return new Set(rows.map(String).filter(Boolean));
}

async function dismissedWrongIds(userId) {
  const rows = await getStoredArray(`${DISMISSED_WRONG_PREFIX}${userId ?? "guest"}`);
  return new Set(rows.map(String).filter(Boolean));
}

function attemptQuestionId(attempt) {
  return String(attempt?.question_id ?? attempt?.questionId ?? "");
}

function attemptCreatedAt(attempt) {
  return String(attempt?.created_at ?? attempt?.createdAt ?? "");
}

function attemptViewed(attempt) {
  return Boolean(attempt?.viewed_solution ?? attempt?.viewedSolution);
}

async function attemptContext(userId) {
  const [attempts, favorites, hidden, dismissed, questions] = await Promise.all([
    getAttempts(),
    favoriteIds(userId),
    hiddenIds(userId),
    dismissedWrongIds(userId),
    allQuestions(),
  ]);
  const questionLookup = buildQuestionLookup(questions);
  const ordered = [...attempts].sort(
    (left, right) =>
      compareText(attemptCreatedAt(right), attemptCreatedAt(left)) ||
      number(right?.id) - number(left?.id),
  );
  const stats = new Map();
  const latest = new Map();
  for (const attempt of ordered) {
    const qid = findAttemptQuestion(questionLookup, attempt)?.id || "";
    if (!qid) continue;
    if (!latest.has(qid)) latest.set(qid, attempt.result);
    const item = stats.get(qid) || { attempts: 0, right: 0, wrong: 0 };
    item.attempts += 1;
    if (attempt.result === "right") item.right += 1;
    if (attempt.result === "wrong") item.wrong += 1;
    stats.set(qid, item);
  }
  return { attempts: ordered, favorites, hidden, dismissed, stats, latest };
}

function emptyAttemptContext() {
  return {
    attempts: [],
    favorites: new Set(),
    hidden: new Set(),
    dismissed: new Set(),
    stats: new Map(),
    latest: new Map(),
  };
}

function publicQuestion(question, context, withSolution = false) {
  const stats = context?.stats.get(question.id) || {
    attempts: 0,
    right: 0,
    wrong: 0,
  };
  const latest = context?.latest.get(question.id);
  const result = {
    ...question,
    has_image: question.images.length > 0,
    stats: {
      attempts: stats.attempts,
      correct_rate:
        stats.attempts > 0
          ? Math.round((stats.right / stats.attempts) * 10000) / 10000
          : null,
      level_fit: question.level_fit,
    },
    my_status:
      stats.wrong > 0 ? "wrong" : latest === "right" ? "right" : "untouched",
    is_favorite: Boolean(context?.favorites.has(question.id)),
  };
  if (!withSolution) result.solution = null;
  return result;
}

function sourceGroup(source) {
  const value = text(source);
  if (value.startsWith("考研")) return "kaoyan";
  if (value.includes("竞赛")) return "contest";
  return "other";
}

function questionMatches(question, filters, context) {
  if (!isVisible(question) && !filters.includeHidden) return false;
  if (context.hidden.has(question.id) && !filters.includeHidden) return false;
  if (filters.kp && question.kp_main !== filters.kp && !question.kp_rel.includes(filters.kp)) {
    return false;
  }
  if (filters.chapter && question.chapter !== filters.chapter) return false;
  if (filters.section && question.section !== filters.section) return false;
  if (filters.level_min !== null && filters.level_min !== undefined &&
      question.level < number(filters.level_min)) return false;
  if (filters.level_max !== null && filters.level_max !== undefined &&
      question.level > number(filters.level_max)) return false;
  if (filters.type && question.type !== filters.type) return false;
  if (filters.source && question.source !== filters.source) return false;
  if (filters.src && sourceGroup(question.source) !== filters.src) return false;
  const query = text(filters.q).toLowerCase();
  if (query) {
    const haystack = `${question.stem}\n${question.kp_main}\n${question.source}`.toLowerCase();
    if (!haystack.includes(query)) return false;
  }
  return true;
}

function clampPage(page, size, total) {
  const current = Math.max(1, number(page, 1));
  const pages = Math.max(1, Math.ceil(total / size));
  return Math.min(current, pages);
}

async function listQuestions(params, headers) {
  const context = params?.user_id
    ? await attemptContext(params.user_id)
    : emptyAttemptContext();
  const filters = {
    kp: params?.kp || null,
    chapter: params?.chapter || null,
    section: params?.section || null,
    level_min: params?.level_min ?? null,
    level_max: params?.level_max ?? null,
    source: params?.source || null,
    src: params?.src || null,
    type: params?.type || null,
    q: params?.q || "",
    includeHidden: Boolean(params?.include_hidden),
  };
  const size = Math.max(1, Math.min(100, number(params?.size, 20)));
  const sort = text(params?.sort) || "created_at";
  const questions = (await allQuestions())
    .filter((question) => questionMatches(question, filters, context));
  questions.sort((left, right) => {
    if (sort === "level") {
      return left.level - right.level || compareText(left.id, right.id);
    }
    if (sort === "my_wrong") {
      const leftWrong = context.stats.get(left.id)?.wrong || 0;
      const rightWrong = context.stats.get(right.id)?.wrong || 0;
      return rightWrong - leftWrong || compareText(left.id, right.id);
    }
    return compareText(right.created_at, left.created_at) ||
      compareText(right.id, left.id);
  });
  const total = questions.length;
  const page = clampPage(params?.page, size, total);
  const start = (page - 1) * size;
  return {
    items: questions
      .slice(start, start + size)
      .map((question) => publicQuestion(question, context, false)),
    total,
    page,
    size,
  };
}

function hist(questions) {
  const values = Array.from({ length: 6 }, (_, level) => ({
    level,
    count: 0,
  }));
  questions.forEach((question) => {
    const level = Math.max(0, Math.min(5, number(question.level)));
    values[level].count += 1;
  });
  return values;
}

async function examPapers() {
  const groups = new Map();
  for (const question of await allQuestions()) {
    if (!isVisible(question)) continue;
    if (question.exam_year === null || !question.exam_org) continue;
    const key = `${question.exam_year}\u0000${question.exam_org}`;
    const current = groups.get(key) || {
      year: question.exam_year,
      paper: question.exam_org,
      exam_type: question.exam_type || "",
      question_count: 0,
      first_question_id: question.id,
    };
    current.question_count += 1;
    if (compareText(question.id, current.first_question_id) < 0) {
      current.first_question_id = question.id;
    }
    if (!current.exam_type && question.exam_type) current.exam_type = question.exam_type;
    groups.set(key, current);
  }
  const items = [...groups.values()].sort(
    (left, right) =>
      right.year - left.year ||
      compareText(left.paper, right.paper),
  );
  return {
    items,
    total: items.length,
    question_total: items.reduce((sum, item) => sum + item.question_count, 0),
  };
}

async function examPaperQuestions(year, paper) {
  const targetYear = number(year, 0);
  const targetPaper = text(paper);
  const typeOrder = { single: 0, judge: 1, truefalse: 1, blank: 2, calc: 3, proof: 4 };
  const items = (await allQuestions())
    .filter((question) =>
      isVisible(question) &&
      question.exam_year === targetYear &&
      question.exam_org === targetPaper)
    .sort((left, right) =>
      (typeOrder[left.type] ?? 9) - (typeOrder[right.type] ?? 9) ||
      left.level - right.level ||
      compareText(left.id, right.id))
    .map((question) => ({
      id: question.id,
      stem: question.stem,
      type: question.type,
      level: question.level,
      kp_main: question.kp_main,
      source: question.source,
      exam_year: question.exam_year,
      exam_type: question.exam_type,
      exam_org: question.exam_org,
    }));
  if (!items.length) throw new Error("这套真题不存在或暂无可练题目");
  return {
    year: targetYear,
    paper: targetPaper,
    title: `${targetYear} 年 · ${targetPaper}`,
    count: items.length,
    items,
  };
}

function chapterOrder(name) {
  const chinese = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
  const match = /^第([一二三四五六七八九十\d]+)章/.exec(name);
  if (!match) return 999;
  return Number(match[1]) || chinese[match[1]] || 999;
}

async function topics() {
  const questions = (await allQuestions()).filter(isVisible);
  const chapterMap = new Map();
  const kpMap = new Map();
  const sourceCounts = { kaoyan: 0, contest: 0, other: 0 };
  const typeCounts = new Map();
  const kpOrder = new Map(
    Object.keys(knowledgePoints).map((kp, index) => [kp, index]),
  );
  const sectionOrder = new Map();
  for (const item of Object.values(knowledgePoints)) {
    if (!sectionOrder.has(item.section)) sectionOrder.set(item.section, sectionOrder.size);
  }
  for (const question of questions) {
    if (!chapterMap.has(question.chapter)) chapterMap.set(question.chapter, []);
    chapterMap.get(question.chapter).push(question);

    const kp = kpMap.get(question.kp_main) || {
      kp: question.kp_main,
      count: 0,
      questions: [],
    };
    kp.count += 1;
    kp.questions.push(question);
    kpMap.set(question.kp_main, kp);

    sourceCounts[sourceGroup(question.source)] += 1;
    typeCounts.set(question.type, (typeCounts.get(question.type) || 0) + 1);
  }
  const chapters = [...chapterMap.entries()]
    .map(([name, items]) => {
      const sectionMap = new Map();
      for (const question of items) {
        if (!sectionMap.has(question.section)) sectionMap.set(question.section, []);
        sectionMap.get(question.section).push(question);
      }
      const children = [...sectionMap.entries()]
        .sort(([left], [right]) =>
          (sectionOrder.get(left) ?? 999) - (sectionOrder.get(right) ?? 999) ||
          left.localeCompare(right, "zh-CN"))
        .map(([section, sectionQuestions]) => {
        const sectionKps = [...new Set(sectionQuestions.map((item) => item.kp_main))]
          .sort((left, right) => (kpOrder.get(left) ?? 999) - (kpOrder.get(right) ?? 999));
        return {
          name: section,
          section,
          kp: sectionKps[0] || "",
          count: sectionQuestions.length,
          level_hist: hist(sectionQuestions),
          kps: sectionKps.map((kp) => {
            const detail = kpMap.get(kp);
            return {
              kp,
              count: detail?.count || 0,
              level_hist: hist(detail?.questions || []),
            };
          }),
        };
      });
      return {
        name,
        chapter: name,
        count: items.length,
        level_hist: hist(items),
        children,
      };
    })
    .sort((left, right) => chapterOrder(left.name) - chapterOrder(right.name) ||
      left.name.localeCompare(right.name, "zh-CN"));
  return {
    chapters,
    kps: [...kpMap.values()]
      .sort((left, right) => right.count - left.count)
      .map(({ kp, count, questions: items }) => ({
        kp,
        count,
        level_hist: hist(items),
      })),
    sources: [
      { key: "kaoyan", label: "考研真题（1987–2025）", count: sourceCounts.kaoyan },
      { key: "contest", label: "竞赛真题（第 9–16 届）", count: sourceCounts.contest },
      { key: "other", label: "其他来源", count: sourceCounts.other },
    ].filter((item) => item.count > 0),
    types: [...typeCounts.entries()].map(([type, count]) => ({ type, count })),
    level_hist: hist(questions),
    total: questions.length,
    practice_counts: {
      total: questions.length,
      practice: questions.length,
      needs_attention: 0,
      rejected: 0,
      rendered_without_kp: 0,
      pending: 0,
      offline: 0,
      split_total: questions.length,
      diagnostic: questions.filter((item) => item.level >= 1 && item.level <= 3).length,
    },
  };
}

function studyPreview(stem) {
  return text(stem)
    .replace(/\$+/g, "")
    .replace(/\\[A-Za-z]+/g, "")
    .replace(/\s+/g, " ")
    .slice(0, 120);
}

async function wrongbook(userId, page = 1, size = 20) {
  const [questions, context] = await Promise.all([
    allQuestions(),
    attemptContext(userId),
  ]);
  const questionMap = new Map(questions.filter(isVisible).map((item) => [item.id, item]));
  const questionLookup = buildQuestionLookup(questions);
  const byQuestion = new Map();
  for (const attempt of [...context.attempts].reverse()) {
    const qid = findAttemptQuestion(questionLookup, attempt)?.id || "";
    if (!qid) continue;
    const current = byQuestion.get(qid) || {
      id: qid,
      latest: "",
      wrong_count: 0,
      last_wrong_at: "",
      favorited_at: "",
    };
    current.latest = attempt.result;
    if (attempt.result === "wrong") {
      current.wrong_count += 1;
      current.last_wrong_at = attemptCreatedAt(attempt);
    }
    byQuestion.set(qid, current);
  }
  const favoriteDates = new Map(
    (await getStoredArray(`${FAVORITES_PREFIX}${userId ?? "guest"}`))
      .map((item) => [String(item?.id ?? item), text(item?.created_at)]),
  );
  const items = [...byQuestion.values()]
    .filter((item) =>
      item.wrong_count > 0 &&
      !context.dismissed.has(item.id) &&
      questionMap.has(item.id))
    .map((item) => {
      const question = questionMap.get(item.id);
      return {
        id: question.id,
        stem: question.stem,
        preview: studyPreview(question.stem),
        level: question.level,
        kp_main: question.kp_main,
        source: question.source,
        origin: question.origin,
        origin_user: question.origin_user,
        qtype: question.type,
        wrong_count: item.wrong_count,
        last_wrong_at: item.last_wrong_at,
        favorited_at: favoriteDates.get(item.id) || null,
        resolved: item.latest === "right",
      };
    })
    .sort((left, right) =>
      Number(left.resolved) - Number(right.resolved) ||
      compareText(right.last_wrong_at, left.last_wrong_at) ||
      compareText(left.id, right.id));
  const pageSize = Math.max(1, Math.min(1000, number(size, 20)));
  const actualPage = clampPage(page, pageSize, items.length);
  const start = (actualPage - 1) * pageSize;
  return {
    total: items.length,
    page: actualPage,
    size: pageSize,
    items: items.slice(start, start + pageSize),
  };
}

async function favorites(userId, page = 1, size = 20) {
  const [questions, records] = await Promise.all([
    allQuestions(),
    getStoredArray(`${FAVORITES_PREFIX}${userId ?? "guest"}`),
  ]);
  const questionMap = new Map(questions.filter(isVisible).map((item) => [item.id, item]));
  const items = records
    .map((record) => {
      const question = questionMap.get(String(record?.id ?? record));
      if (!question) return null;
      return {
        id: question.id,
        stem: question.stem,
        preview: studyPreview(question.stem),
        level: question.level,
        kp_main: question.kp_main,
        source: question.source,
        origin: question.origin,
        origin_user: question.origin_user,
        qtype: question.type,
        wrong_count: 0,
        last_wrong_at: null,
        favorited_at: text(record?.created_at) || "2026-01-01T00:00:00.000Z",
        resolved: false,
      };
    })
    .filter(Boolean)
    .sort((left, right) =>
      compareText(right.favorited_at, left.favorited_at) ||
      compareText(left.id, right.id));
  const pageSize = Math.max(1, Math.min(1000, number(size, 20)));
  const actualPage = clampPage(page, pageSize, items.length);
  const start = (actualPage - 1) * pageSize;
  return {
    total: items.length,
    page: actualPage,
    size: pageSize,
    items: items.slice(start, start + pageSize),
  };
}

async function addFavorites(ids, userId) {
  const key = `${FAVORITES_PREFIX}${userId ?? "guest"}`;
  const current = await getStoredArray(key);
  const existing = new Set(current.map((item) => String(item?.id ?? item)));
  let added = 0;
  for (const id of asArray(ids).map(String)) {
    if (!id || existing.has(id)) continue;
    current.push({ id, created_at: new Date().toISOString() });
    existing.add(id);
    added += 1;
  }
  await storeArray(key, current);
  return added;
}

async function removeFavorites(ids, userId) {
  const key = `${FAVORITES_PREFIX}${userId ?? "guest"}`;
  const current = await getStoredArray(key);
  const remove = new Set(asArray(ids).map(String));
  const next = current.filter((item) => !remove.has(String(item?.id ?? item)));
  await storeArray(key, next);
  return current.length - next.length;
}

async function hideQuestion(qid, userId, hidden) {
  const key = `${HIDDEN_PREFIX}${userId ?? "guest"}`;
  const current = new Set((await getStoredArray(key)).map(String));
  const before = current.size;
  if (hidden) current.add(String(qid));
  else current.delete(String(qid));
  await storeArray(key, [...current]);
  return current.size !== before;
}

async function dismissWrong(qid, userId) {
  const key = `${DISMISSED_WRONG_PREFIX}${userId ?? "guest"}`;
  const current = new Set((await getStoredArray(key)).map(String));
  const before = current.size;
  current.add(String(qid));
  await storeArray(key, [...current]);
  return current.size !== before;
}

async function curveForAttempts(attempts) {
  const counts = new Map();
  for (const attempt of attempts) {
    const day = attemptCreatedAt(attempt).slice(0, 10);
    if (day) counts.set(day, (counts.get(day) || 0) + 1);
  }
  const out = [];
  const today = new Date();
  for (let offset = 29; offset >= 0; offset -= 1) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - offset);
    const key = localDateKey(date);
    out.push({ date: key, n: counts.get(key) || 0 });
  }
  return out;
}

async function profile(userId) {
  const effectiveUserId = userId || LOCAL_USER_ID;
  const [details, attempts, context, summary] = await Promise.all([
    profileDetails(effectiveUserId),
    getAttempts(),
    attemptContext(effectiveUserId),
    profileSummary(effectiveUserId),
  ]);
  const hidden = (await allQuestions()).filter((item) =>
    context.hidden.has(item.id));
  return {
    ...details,
    topics: [...(details.topics || [])].sort(
      (left, right) => number(left.mastery, 0.5) - number(right.mastery, 0.5),
    ),
    curve: await curveForAttempts(attempts),
    hidden,
    summary,
  };
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(String(value));
  if (globalThis.crypto?.subtle) {
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  let hash = 2166136261;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

async function localUsers() {
  return getStoredArray(USERS_KEY);
}

async function createLocalUser(nickname, password, classCode = "") {
  const name = text(nickname);
  if (name.length < 2) throw new Error("昵称至少两个字");
  if (String(password || "").length < 4) throw new Error("密码至少四位");
  const users = await localUsers();
  if (users.some((user) => user.nickname === name)) throw new Error("这个昵称已经注册");
  const user = {
    user_id: `local-${Date.now()}`,
    nickname: name,
    role: "student",
    class_code: text(classCode) || null,
    password_hash: await sha256(password),
  };
  await storeArray(USERS_KEY, [...users, user]);
  return {
    user_id: user.user_id,
    nickname: user.nickname,
    role: user.role,
    token: `local-token-${user.user_id}`,
  };
}

/**
 * 本地模式下新建教师账号。管理员页会带 X-Admin-Token；
 * 管理员口令在本地由 AdminGate 校验，这里只拒绝完全没有口令的调用。
 */
async function createLocalTeacher(nickname, password, adminToken) {
  if (!text(adminToken)) throw new Error("需要管理员口令");
  const name = text(nickname);
  if (name.length < 2) throw new Error("昵称至少两个字");
  if (String(password || "").length < 4) throw new Error("密码至少四位");
  const users = await localUsers();
  const existingIndex = users.findIndex((user) => user.nickname === name);
  if (existingIndex >= 0) {
    const existing = users[existingIndex];
    const previousRole = existing.role || "student";
    const promoted = previousRole !== "teacher";
    if (promoted) {
      users[existingIndex] = { ...existing, role: "teacher" };
      await storeArray(USERS_KEY, users);
    }
    return {
      user_id: existing.user_id,
      nickname: existing.nickname,
      role: "teacher",
      token: `local-token-${existing.user_id}`,
      existing: true,
      promoted,
      previous_role: previousRole,
    };
  }
  const user = {
    user_id: `local-teacher-${Date.now()}`,
    nickname: name,
    role: "teacher",
    class_code: null,
    password_hash: await sha256(password),
  };
  await storeArray(USERS_KEY, [...users, user]);
  return {
    user_id: user.user_id,
    nickname: user.nickname,
    role: user.role,
    token: `local-token-${user.user_id}`,
  };
}

async function promoteLocalTeacher(nickname, adminToken) {
  if (!text(adminToken)) throw new Error("需要管理员口令");
  const name = text(nickname);
  if (!name) throw new Error("请输入要升级的账号昵称");
  const users = await localUsers();
  const index = users.findIndex((user) => user.nickname === name);
  if (index < 0) throw new Error("没有找到这个昵称对应的账号");
  const current = users[index];
  const before = {
    user_id: current.user_id,
    nickname: current.nickname,
    role: current.role || "student",
  };
  const next = { ...current, role: "teacher" };
  if (before.role !== "teacher") {
    users[index] = next;
    await storeArray(USERS_KEY, users);
  }
  return {
    ok: true,
    changed: before.role !== "teacher",
    before,
    after: {
      user_id: next.user_id,
      nickname: next.nickname,
      role: next.role,
    },
  };
}

export async function loginLocalUser(nickname, password) {
  const name = text(nickname);
  const user = (await localUsers()).find((item) => item.nickname === name);
  if (!user) {
    const error = new Error("昵称或密码不对");
    error.code = "local_user_not_found";
    throw error;
  }
  const passwordHash = await sha256(password);
  if (user.password_hash !== passwordHash) throw new Error("昵称或密码不对");
  return {
    user_id: user.user_id,
    nickname: user.nickname,
    role: user.role || "student",
    token: `local-token-${user.user_id}`,
  };
}

async function updateQuestion(qid, patch) {
  const questions = await allQuestions();
  const current = questions.find((item) => item.id === String(qid));
  if (!current) throw new Error("题目不存在");
  const updated = normalizeQuestion({ ...current, ...patch, id: current.id });
  await putQuestions([updated]);
  const logs = await getStoredArray(`${EDIT_LOGS_PREFIX}${qid}`);
  await storeArray(`${EDIT_LOGS_PREFIX}${qid}`, [
    ...logs,
    {
      id: Date.now(),
      fields: Object.keys(patch || {}),
      old_value: current,
      new_value: updated,
      created_at: new Date().toISOString(),
    },
  ]);
  const context = await attemptContext();
  return { ok: true, question: publicQuestion(updated, context, true) };
}

async function deleteQuestion(qid, hard = false) {
  if (!hard) return updateQuestion(qid, { deleted_at: new Date().toISOString() });
  const db = await openDb();
  const transaction = db.transaction("questions", "readwrite");
  transaction.objectStore("questions").delete(String(qid));
  await new Promise((resolve, reject) => {
    transaction.oncomplete = resolve;
    transaction.onerror = () => reject(transaction.error);
  });
  return { ok: true };
}

function answerTextFromQuestion(question) {
  const steps = question.solution || [];
  if (!steps.length) return `本地题库暂无分步解析。参考答案：${question.answer || "未录入"}`;
  return `本地解析（来自 IndexedDB）：\n\n${steps
    .map((step, index) => `${index + 1}. ${step}`)
    .join("\n\n")}`;
}

function makePdf(ids) {
  const safeLines = ["Gaoshu local practice set", "", ...ids.map((id) => `Question ${id}`)];
  const stream = safeLines
    .map((line, index) => `${index === 0 ? "" : "0 -24 Td "}(${line.replace(/[()\\]/g, "\\$&")}) Tj`)
    .join("\n");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${new TextEncoder().encode(stream).length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xrefOffset = new TextEncoder().encode(pdf).length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  offsets.slice(1).forEach((offset) => {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  });
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return new Blob([pdf], { type: "application/pdf" });
}

function pathParts(path) {
  const url = new URL(path, "http://local.invalid");
  return {
    pathname: decodeURIComponent(url.pathname),
    query: Object.fromEntries(url.searchParams.entries()),
  };
}

function mergedQuery(params, query) {
  return { ...query, ...(params || {}) };
}

async function localRequest(path, options = {}) {
  await ensureLibrary();
  const { pathname, query: rawQuery } = pathParts(path);
  const query = mergedQuery(options.params, rawQuery);
  const body = options.body ?? {};
  const method = String(options.method || "GET").toUpperCase();
  const userId = body.user_id ?? query.user_id;

  if (pathname === "/api/client_state") {
    if (method === "POST") {
      await setMeta("clientState", body);
      return body;
    }
    return (await getMeta("clientState")) || {};
  }
  if (pathname === "/api/topics") return topics();
  if (pathname === "/api/exam-papers") return examPapers();
  if (pathname === "/api/exam-papers/questions") {
    return examPaperQuestions(query.year, query.paper);
  }
  if (pathname === "/api/questions" && method === "GET") return listQuestions(query, options.headers);
  if (pathname === "/api/questions" && method === "POST") {
    const question = normalizeQuestion({
      ...body,
      id: body.id || `LOCAL-${Date.now()}`,
      proof_state: body.proof_state || "rendered",
      created_at: body.created_at || new Date().toISOString(),
      updated_at: new Date().toISOString(),
    });
    await putQuestions([question]);
    return publicQuestion(question, await attemptContext(userId), true);
  }

  let match = /^\/api\/questions\/([^/]+)$/.exec(pathname);
  if (match) {
    const qid = match[1];
    const questions = await allQuestions();
    const question = questions.find((item) => item.id === qid);
    if (!question) throw new Error("题目不存在或未上架");
    if (method === "GET") {
      return publicQuestion(
        question,
        query.user_id ? await attemptContext(query.user_id) : emptyAttemptContext(),
        true,
      );
    }
    if (method === "PATCH" || method === "PUT") return updateQuestion(qid, body);
    if (method === "DELETE") return deleteQuestion(qid, query.hard === "1");
  }

  match = /^\/api\/questions\/([^/]+)\/similar$/.exec(pathname);
  if (match) {
    const target = (await allQuestions()).find((item) => item.id === match[1]);
    if (!target) throw new Error("题目不存在");
    const sameKp = (await allQuestions())
      .filter((item) => isVisible(item) && item.id !== target.id && item.kp_main === target.kp_main)
      .sort((left, right) => left.level - right.level || compareText(left.id, right.id));
    const sameSection = (await allQuestions())
      .filter((item) =>
        isVisible(item) &&
        item.id !== target.id &&
        item.section === target.section &&
        item.kp_main !== target.kp_main)
      .sort((left, right) => left.level - right.level || compareText(left.id, right.id));
    const limit = number(query.limit, 0);
    const clean = (items) => items
      .slice(0, limit > 0 ? limit : undefined)
      .map((item) => ({
        id: item.id,
        stem: item.stem,
        kp_main: item.kp_main,
        level: item.level,
        type: item.type,
      }));
    return {
      target: { id: target.id, kp_main: target.kp_main, section: target.section },
      groups: [
        { key: "same-kp", title: "同知识点", items: clean(sameKp) },
        { key: "others", title: "同小节其他知识点", items: clean(sameSection) },
      ],
    };
  }

  match = /^\/api\/questions\/([^/]+)\/(hide|unhide|report_kp|offline|restore|delete|undelete|rollback)$/.exec(pathname);
  if (match) {
    const qid = match[1];
    const action = match[2];
    if (action === "hide" || action === "unhide") {
      const changed = await hideQuestion(qid, body.user_id, action === "hide");
      return {
        hidden: action === "hide",
        changed,
        message: action === "hide" ? "已折叠，可在设置里恢复" : "已恢复显示",
      };
    }
    if (action === "report_kp") {
      const reports = await getStoredArray(REPORTS_KEY);
      const duplicate = reports.some(
        (item) => item.qid === qid && String(item.user_id) === String(body.user_id),
      );
      if (!duplicate) {
        await storeArray(REPORTS_KEY, [
          ...reports,
          {
            id: Date.now(),
            qid,
            user_id: body.user_id,
            note: text(body.note),
            created_at: new Date().toISOString(),
          },
        ]);
      }
      return {
        ok: true,
        duplicate,
        message: duplicate ? "这道题你已经反馈过了" : "已收到，会有人复核这道题的知识点",
      };
    }
    if (action === "offline") return updateQuestion(qid, { proof_state: "offline" });
    if (action === "restore") return updateQuestion(qid, { proof_state: "rendered" });
    if (action === "delete") return updateQuestion(qid, { deleted_at: new Date().toISOString() });
    if (action === "undelete") return updateQuestion(qid, { deleted_at: null });
    return { ok: true };
  }

  match = /^\/api\/questions\/([^/]+)\/edit_log$/.exec(pathname);
  if (match) return getStoredArray(`${EDIT_LOGS_PREFIX}${match[1]}`);

  if (pathname === "/api/attempts" && method === "POST") {
    if (!body.question_id) throw new Error("缺少题目 ID");
    if (!["right", "wrong"].includes(body.result)) throw new Error("result 只能是 right / wrong");
    if (body.result === "wrong" && (!body.error_type || body.error_type === "none")) {
      throw new Error("做错了要选一个错因");
    }
    const questions = await allQuestions();
    const questionLookup = buildQuestionLookup(questions);
    const question = findQuestionByLegacyId(questionLookup, body.question_id);
    if (!question || !isVisible(question)) throw new Error("题目不存在或还没上架");
    const attemptId = await addAttempt({
      userId: String(body.user_id ?? "local-user"),
      questionId: question.id,
      result: body.result,
      errorType: body.error_type || "none",
      seconds: Math.max(0, Math.min(86400, number(body.seconds))),
      viewedSolution: Boolean(body.viewed_solution),
      source: body.source || "practice",
      createdAt: new Date().toISOString(),
    });
    await recalcMastery(String(body.user_id ?? "local-user"), question.kp_main);
    const context = await attemptContext(body.user_id);
    const stats = context.stats.get(question.id) || { right: 0, attempts: 0 };
    return {
      ok: true,
      mastery:
        stats.attempts > 0
          ? Math.round((stats.right / stats.attempts) * 10000) / 10000
          : 0.5,
      kp: question.kp_main,
      attempt_id: attemptId,
    };
  }

  match = /^\/api\/attempts\/(\d+)\/viewed$/.exec(pathname);
  if (match) {
    const attemptId = Number(match[1]);
    const db = await openDb();
    const transaction = db.transaction("attempts", "readwrite");
    const store = transaction.objectStore("attempts");
    const request = store.get(attemptId);
    const attempt = await new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (attempt) {
      store.put({
        ...attempt,
        viewedSolution: 1,
        viewed_solution: 1,
      });
    }
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
    });
    return { ok: Boolean(attempt) };
  }

  if (pathname === "/api/me/attempts") {
    const attempts = (await getAttempts()).sort(
      (left, right) =>
        compareText(attemptCreatedAt(right), attemptCreatedAt(left)) ||
        number(right.id) - number(left.id),
    );
    return {
      items: attempts.map((attempt) => ({
        attempt_id: String(attempt.id),
        qid: attemptQuestionId(attempt),
        correct: attempt.result === "right" ? 1 : 0,
        use_sec: number(attempt.seconds),
        error_type: attempt.errorType ?? attempt.error_type ?? "",
        ts: attemptCreatedAt(attempt),
        source: attempt.source || "practice",
      })),
    };
  }
  if (pathname === "/api/qbank/upload_attempts") {
    return localRequest("/api/me/attempts", {});
  }
  if (pathname === "/api/profile") return profile(userId);
  if (pathname === "/api/recommend") {
    const types = String(query.types || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const levels = String(query.levels || "")
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean)
      .map((value) => Number(value))
      .filter((value) => Number.isFinite(value));
    return practicePlan(userId, number(query.n, 8), {
      types: types.length ? types : null,
      levels: levels.length ? levels : null,
      sourceKw: String(query.source_kw || "").trim(),
      order: String(query.order || "").trim(),
    });
  }
  if (pathname === "/api/diagnostic") {
    const items = await diagnosticIds(userId);
    return {
      items: items.map((item) => {
        const question = normalizeQuestion(item);
        return publicQuestion(question, { favorites: new Set(), stats: new Map(), latest: new Map() }, false);
      }),
      available: items.length,
      ...(items.length < 12 ? { shortfall: true } : {}),
    };
  }
  if (pathname === "/api/diagnostic/submit") {
    const answered = asArray(body.answers);
    const deduped = new Map();
    for (const answer of answered) deduped.set(String(answer.question_id), answer);
    if (!deduped.size) throw new Error("诊断答案不能为空");
    const accepted = [...deduped.values()].filter((answer) =>
      ["right", "wrong"].includes(answer.result));
    const topics = await applyDiagnostic(userId, accepted);
    await setMeta(`${DIAGNOSTIC_SUBMITTED_PREFIX}${userId}`, true);
    return {
      topics,
      accepted: accepted.length,
      duplicates_ignored: answered.length - deduped.size,
      ignored: [],
    };
  }
  if (pathname === "/api/wrongbook") return wrongbook(userId, query.page, query.size);
  match = /^\/api\/wrongbook\/([^/]+)$/.exec(pathname);
  if (match && method === "DELETE") {
    await dismissWrong(match[1], userId);
    return { ok: true };
  }
  if (pathname === "/api/wrongbook/dismiss") {
    let removed = 0;
    for (const id of asArray(body.ids)) {
      if (await dismissWrong(id, body.user_id)) removed += 1;
    }
    return {
      ok: true,
      removed,
      requested: asArray(body.ids).length,
      skipped: asArray(body.ids).length - removed,
    };
  }
  if (pathname === "/api/favorites") return favorites(userId, query.page, query.size);
  if (pathname === "/api/favorites/add") {
    const added = await addFavorites(body.ids, body.user_id);
    return { ok: true, added, skipped: asArray(body.ids).length - added };
  }
  if (pathname === "/api/favorites/remove") {
    const removed = await removeFavorites(body.ids, body.user_id);
    return { ok: true, removed, skipped: asArray(body.ids).length - removed };
  }
  match = /^\/api\/favorites\/([^/]+)$/.exec(pathname);
  if (match) {
    if (method === "DELETE") {
      await removeFavorites([match[1]], userId);
      return { ok: true, favorited: false };
    }
    await addFavorites([match[1]], userId);
    return { ok: true, favorited: true };
  }
  if (pathname === "/api/practice/reasons") {
    const items = asArray(body.items).slice(0, 50).map((item) => ({
      question_id: String(item.question_id),
      why: text(item.why).slice(0, 160),
      created_at: new Date().toISOString(),
    }));
    await setMeta(`${PRACTICE_REASONS_PREFIX}${body.user_id}`, items);
    return { ok: true, saved: items.length };
  }
  if (pathname === "/api/seed/status") {
    const count = await countQuestions();
    return {
      state: "idle",
      total: count,
      ok: count,
    };
  }
  if (pathname === "/api/settings/mastery") {
    if (method === "PUT") {
      const days = number(body.half_life_days, 10);
      if (days < 1 || days > 365) throw new Error("半衰期要在 1–365 天之间");
      await setMeta(`half_life:${getUser()?.user_id || "local-user"}`, days);
      return { ok: true, half_life_days: days };
    }
    return {
      half_life_days: await userHalfLifeDays(getUser()?.user_id || "local-user"),
    };
  }
  if (pathname === "/api/auth/register") {
    return createLocalUser(body.nickname, body.password, body.class_code);
  }
  if (pathname === "/api/auth/login") {
    return loginLocalUser(body.nickname, body.password);
  }
  if (pathname === "/api/auth/logout") return { ok: true };
  if (pathname === "/api/auth/me") {
    const token = String(options.headers?.Authorization || "").replace(/^Bearer\s+/i, "");
    const uid = token.replace(/^local-token-/, "");
    const user = (await localUsers()).find((item) => String(item.user_id) === uid);
    if (!user) throw unauthorizedError("登录已失效，请重新登录");
    return {
      user_id: user.user_id,
      nickname: user.nickname,
      role: user.role,
      token,
    };
  }
  if (pathname === "/api/ai/explain") {
    const question = (await allQuestions()).find((item) => item.id === String(body.question_id));
    if (!question) return { text: "", fallback: true, message: "题目不存在" };
    if (!readLlmConfig().key) {
      return {
        text: "",
        fallback: true,
        message: "还没有配置 API Key，去设置页填一个 DeepSeek Key 才能用 AI 讲解。",
      };
    }
    const modeKey = ["idea", "hint", "full"][number(body.hint_level, 1) - 1] || "idea";
    const answer = await explainQuestion(
      question,
      modeKey,
      undefined,
      body.thinking === true,
      body.web === true,
    );
    return { text: answer, fallback: false };
  }
  if (pathname === "/api/ai/followup") {
    const question = (await allQuestions()).find((item) => item.id === String(body.question_id));
    if (!question) return { text: "", fallback: true, message: "题目不存在" };
    if (!readLlmConfig().key) {
      return {
        text: "",
        fallback: true,
        message: "还没有配置 API Key，去设置页填一个 DeepSeek Key 才能用 AI 追问。",
      };
    }
    const answer = await followupQuestion(
      question,
      body.history,
      body.question,
      undefined,
      body.thinking === true,
      body.web === true,
    );
    return { text: answer.text, fallback: false };
  }
  if (pathname === "/api/ai/recommend") {
    const mode = String(body.mode || "profile").trim() || "profile";
    const plan = String(body.plan || "");
    const request = String(body.request || "");
    return pickQuestions(
      body.candidates,
      body.profile_summary,
      number(body.want, 8),
      mode,
      plan,
      request,
      undefined,
      body.thinking === true,
    );
  }
  if (pathname === "/api/ai/exam-paper") {
    const candidates = (await allQuestions())
      .filter((question) => isVisible(question) && question.exam_year !== null)
      .sort((left, right) =>
        right.exam_year - left.exam_year ||
        left.level - right.level ||
        compareText(left.id, right.id));
    return composeExamPaper(
      String(body.request || ""),
      body.time_budget_minutes,
      candidates,
    );
  }
  if (pathname === "/api/ai/profile_text") {
    const summary = await profileSummary(userId || LOCAL_USER_ID);
    const topics = asArray(summary?.topics);
    const weakest = topics[0] || null;
    const nDone = summary?.n_done ?? 0;
    const config = readLlmConfig();
    if (!config.key) {
      let profileText;
      if (!nDone) {
        profileText =
          "还没有作答记录。建议先做一套 12 道的诊断卷，系统会按你的薄弱点排练习单。" +
          "配置 API Key 后，这里会换成针对你的分析。";
      } else if (weakest) {
        profileText =
          `你已经做了 ${nDone} 道题。目前最弱的是「${weakest.kp}」（掌握度 ${Number(weakest.mastery).toFixed(2)}）。` +
          "下一步建议先把这一节的基础题连做 8 道，做对到 0.7 以上再往上加难度。" +
          "配置 API Key 后，这里会换成 AI 写的分析。";
      } else {
        profileText =
          `已经做了 ${nDone} 道题，继续按练习单推进即可。配置 API Key 后可看 AI 分析。`;
      }
      return { text: profileText, fallback: true, code: "no_key" };
    }

    const summaryJson = JSON.stringify(summary || {});
    const prompt =
      "根据这份学习档案，写一段 100 字以内的中文建议：短板是什么、下一步做什么。" +
      "不要鼓励话，直接说结论。\n" +
      Array.from(summaryJson).slice(0, 2500).join("");
    try {
      const payload = {
        model: config.model,
        messages: [
          {
            role: "system",
            content: (
              "你是一位中国大学高等数学助教，学生使用的是同济版《高等数学》上册。" +
              "回答用中文，分步骤，术语准确，不编造题目条件。" +
              "所有数学式子（包括题干、答案、解析中的公式、变量、集合、区间、极限和积分式）" +
              "一律用 $...$ 行内 LaTeX 包裹；上下标只使用 ^{} / _{}，不要使用 Unicode 上下标。" +
              "公式编号不要用 \\tag；行内公式里不许写编号，需要编号时在文字里写「式(1)」。" +
              "填空横线统一写成「（　）」，不要输出下划线占位。" +
              "不要输出 Markdown 代码围栏；要求 JSON 时只给裸 JSON 对象。" +
              "不要输出全角乘号星、双美元公式定界符或竖排公式，确保中文和公式都不乱码。" +
              "\n\n" + CHAT_SCOPE_PROMPT +
              "\n\n" + CRISIS_INTERVENTION_PROMPT
            ),
          },
          { role: "user", content: prompt },
        ],
        temperature: 0.4,
        stream: false,
      };
      if (body.thinking === true) {
        payload.thinking = { type: "enabled" };
        payload.reasoning_effort = "high";
      }
      const response = await fetch(`${config.base}/chat/completions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      if (response.status !== 200) {
        throw new Error(`模型接口返回 HTTP ${response.status}`);
      }
      const data = await response.json();
      const content = data?.choices?.[0]?.message?.content ?? "";
      return { text: String(content).trim(), fallback: false };
    } catch (error) {
      let message = error instanceof Error ? error.message : String(error);
      if (config.key) message = message.split(config.key).join("sk-****");
      message = message
        .replace(/(sk|ak|key)[-_][A-Za-z0-9_.-]{6,}/gi, "sk-****")
        .replace(/[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{8,}/g, "sk-****");
      return {
        text: `AI 暂时不可用（${Array.from(message).slice(0, 300).join("")}），先按练习单推进。`,
        fallback: true,
        code: "llm_error",
      };
    }
  }
  if (pathname === "/api/ai/ping") {
    return { ok: true, message: "本地题库可用（不调用外部 AI）" };
  }
  if (pathname.startsWith("/api/ai/")) {
    return { text: "本地模式没有可分析的班级数据。", fallback: false };
  }

  if (pathname === "/api/qbank/status") {
    return { class_code: "LOCAL", applied_seq: 0, applied_global_seq: 0 };
  }
  if (pathname === "/api/qbank/version") {
    const [count, questions] = await Promise.all([countQuestions(), allQuestions()]);
    return {
      version: `${count}:${questions[0]?.updated_at || ""}:0:0`,
      count,
    };
  }
  if (pathname === "/api/qbank/my_reports") {
    const reports = (await getStoredArray(REPORTS_KEY))
      .filter((item) => String(item.user_id) === String(userId));
    return { items: reports };
  }
  if (pathname === "/api/qbank/pending") {
    return {
      counts: { add: 0, update: 0, remove: 0, total: 0 },
      items: [],
    };
  }
  if (pathname.startsWith("/api/qbank/")) return { ok: true, applied: 0, seq: 0 };

  if (pathname === "/api/admin/queue") {
    const questions = (await allQuestions()).filter((item) => item.proof_state !== "rendered");
    return { items: questions, total: questions.length, reports: [] };
  }
  if (pathname === "/api/admin/deleted") {
    const questions = (await allQuestions()).filter((item) => item.deleted_at);
    return { items: questions, total: questions.length };
  }
  if (pathname === "/api/admin/rejected") return { items: [], total: 0 };
  if (pathname === "/api/admin/seed/retry") {
    return { state: "done", total: await countQuestions(), ok: await countQuestions() };
  }
  if (pathname === "/api/admin/teachers") {
    return createLocalTeacher(
      body.nickname,
      body.password,
      options.headers?.["X-Admin-Token"],
    );
  }
  if (pathname === "/api/admin/teachers/promote") {
    return promoteLocalTeacher(
      body.nickname,
      options.headers?.["X-Admin-Token"],
    );
  }
  if (pathname === "/api/teacher/cloud_warmup") return { ok: true, local: true };
  if (pathname === "/api/teacher/classes") {
    if (method === "POST") {
      const classes = await getStoredArray(CLASSES_KEY);
      const code = `LOCAL${classes.length + 1}`;
      const next = { code, name: text(body.name), student_count: 0 };
      await storeArray(CLASSES_KEY, [...classes, next]);
      return next;
    }
    return getStoredArray(CLASSES_KEY);
  }
  if (pathname === "/api/teacher/roster") {
    const classes = await getStoredArray(`${ROSTER_PREFIX}${body.class_code || query.class_code}`);
    return classes;
  }
  if (pathname === "/api/teacher/overview") {
    return {
      code: query.class_code || "LOCAL",
      students: 0,
      attempts: 0,
      correct_rate: null,
      by_level: [],
    };
  }
  if (pathname === "/api/teacher/review") return { items: [] };
  if (pathname === "/api/teacher/review/archived") return { items: [] };
  if (pathname.startsWith("/api/teacher/")) return { ok: true, items: [], students: 0 };
  if (pathname === "/api/admin/import/commit") {
    const items = asArray(body.items || body.questions).map(normalizeQuestion);
    await putQuestions(items);
    return {
      ok: true,
      batch_id: `local-${Date.now()}`,
      created: items.length,
      updated: 0,
      skipped: 0,
    };
  }
  if (pathname.startsWith("/api/admin/import")) {
    return {
      ok: true,
      preview_token: `local-preview-${Date.now()}`,
      items: [],
      total: 0,
      warnings: [],
      job_id: `local-job-${Date.now()}`,
      state: "done",
    };
  }
  if (pathname === "/api/mybank/questions") {
    const questions = (await allQuestions()).filter((item) => item.origin === "student");
    return { items: questions, total: questions.length };
  }
  if (pathname === "/api/mybank/import/commit") {
    const items = asArray(body.items).map((item) =>
      normalizeQuestion({ ...item, origin: "student" }));
    await putQuestions(items);
    return { ok: true, imported: items.length, batch_id: `local-${Date.now()}` };
  }
  if (pathname.startsWith("/api/mybank/")) {
    return { ok: true, items: [], total: 0, batch_id: `local-${Date.now()}` };
  }
  if (pathname.startsWith("/api/admin/")) {
    return {
      ok: true,
      applied: 0,
      updated: 0,
      created: 0,
      items: [],
      total: 0,
      batch_id: `local-${Date.now()}`,
    };
  }

  if (options.blob) return makePdf(asArray(body.ids).map(String));
  if (pathname === "/api/export/pdf") return makePdf(asArray(body.ids).map(String));
  return { ok: true };
}

async function fileText(file) {
  if (!file) return "";
  if (typeof file.text === "function") return file.text();
  return String(file);
}

function parseCsvLine(line) {
  const cells = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (char === '"' && quoted && line[index + 1] === '"') {
      value += '"';
      index += 1;
    } else if (char === '"') {
      quoted = !quoted;
    } else if (char === "," && !quoted) {
      cells.push(value.trim());
      value = "";
    } else {
      value += char;
    }
  }
  cells.push(value.trim());
  return cells;
}

export async function localMultipart(path, file, options = {}) {
  const content = await fileText(file);
  if (path.includes("roster/parse")) {
    const lines = content.replace(/\r\n?/g, "\n").split("\n").filter(Boolean);
    const rows = lines.slice(1).map((line) => {
      const cells = parseCsvLine(line);
      return {
        student_no: cells[0] || "",
        real_name: cells[1] || "",
      };
    });
    const token = `local-roster-${Date.now()}`;
    transientUploads.set(token, rows);
    return {
      token,
      rows,
      items: rows,
      total: rows.length,
      skipped: [],
      columns: lines[0] ? parseCsvLine(lines[0]) : [],
    };
  }
  if (path.includes("import/preview") || path.includes("preview")) {
    let items = [];
    try {
      const parsed = parseJson(content, null);
      if (Array.isArray(parsed)) items = parsed;
      else if (Array.isArray(parsed?.items)) items = parsed.items;
    } catch {
      items = [];
    }
    const token = `local-preview-${Date.now()}`;
    transientUploads.set(token, items);
    return {
      ok: true,
      preview_token: token,
      token,
      items,
      total: items.length,
      warnings: [],
    };
  }
  return {
    ok: true,
    file_name: file?.name || "",
    total: 0,
    items: [],
  };
}

export async function localAdminExport(fmt = "csv") {
  const questions = await allQuestions();
  const content = JSON.stringify(questions, null, 2);
  return {
    blob: new Blob([content], {
      type: fmt === "json" ? "application/json" : "text/plain;charset=utf-8",
    }),
    filename: `questions.${fmt || "json"}`,
  };
}

export { localRequest };
