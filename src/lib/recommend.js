import {
  addAttempt,
  getAttempts,
  getMasteryMap,
  getMeta,
  getQuestions,
  replaceMastery,
  setMastery,
  setMeta,
} from './localdb.js'

export const ALPHA = 0.2
export const PRIOR = 0.5
export const EBBINGHAUS_RAW_HALF_LIFE = 0.63
export const SUBJECT_SCALE = 15.9
export const DEFAULT_HALF_LIFE = Math.round(EBBINGHAUS_RAW_HALF_LIFE * SUBJECT_SCALE * 10) / 10
export const HALF_LIFE = DEFAULT_HALF_LIFE
export const LEVEL_BIAS = { dont_know: -0.5, misread: 0, calc: 0.5 }
export const FRESH_WEIGHT = { calc: 0.2, misread: 0.3 }
export const ERROR_REASON = {
  dont_know: '这类题上次标记为“不会”，先回炉做基础题',
  calc: '方法你掌握了，这类题上次是算错，练手感',
  misread: '这类题上次看错题意，换新题面练审题',
}

const ERROR_TYPE_ALIASES = {
  calc: 'calc',
  算错: 'calc',
  dont_know: 'dont_know',
  'dont-know': 'dont_know',
  不会: 'dont_know',
  misread: 'misread',
  看错: 'misread',
  看错题: 'misread',
}

export const LOCAL_USER_ID = 'local-user'
const DAY_MS = 24 * 60 * 60 * 1000
const UINT32_MASK = 0xffffffff
const LOWER_MASK = 0x7fffffff
const UPPER_MASK = 0x80000000
const MATRIX_A = 0x9908b0df
const ALL_ATTEMPTS = Number.MAX_SAFE_INTEGER

let clock = () => new Date()
let configuredDataSource

function now() {
  return clock()
}

function isMissing(value) {
  return value === null || value === undefined || value === ''
}

function compareText(left, right) {
  const a = String(left)
  const b = String(right)
  return a < b ? -1 : a > b ? 1 : 0
}

function localDateKey(value = now()) {
  const date = value instanceof Date ? value : new Date(value)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function dateKey(value) {
  return String(value || '').slice(0, 10)
}

function calendarDaysBetween(later, earlier) {
  const laterMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(later)
  const earlierMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(earlier)
  if (!laterMatch || !earlierMatch) return null
  const laterUtc = Date.UTC(
    Number(laterMatch[1]),
    Number(laterMatch[2]) - 1,
    Number(laterMatch[3]),
  )
  const earlierUtc = Date.UTC(
    Number(earlierMatch[1]),
    Number(earlierMatch[2]) - 1,
    Number(earlierMatch[3]),
  )
  return Math.floor((laterUtc - earlierUtc) / DAY_MS)
}

export function normalizeQuestion(question) {
  const rawRelations = question?.kp_rel ?? question?.tags ?? []
  return {
    ...question,
    id: String(question?.id ?? ''),
    kp_main: String(question?.kp_main ?? question?.kp ?? ''),
    kp_rel: Array.isArray(rawRelations) ? rawRelations.map(String) : [],
    level: Number(question?.level),
    level_fit: question?.level_fit ?? question?.levelFit ?? null,
  }
}

export function normalizeAttempt(attempt) {
  return {
    ...attempt,
    id: attempt?.id ?? null,
    question_id: String(attempt?.question_id ?? attempt?.questionId ?? ''),
    result: attempt?.result,
    error_type: attempt?.error_type ?? attempt?.errorType ?? '',
    viewed_solution:
      attempt?.viewed_solution ?? attempt?.viewedSolution ?? 0,
    created_at: attempt?.created_at ?? attempt?.createdAt ?? '',
    source: attempt?.source ?? 'practice',
  }
}

function cleanQuestionId(value) {
  let id = String(value ?? '').trim()
  if (!id) return ''
  try {
    id = decodeURIComponent(id)
  } catch {
    // Keep malformed legacy values as-is; they simply will not match.
  }
  return id.replace(/^#/, '').trim()
}

function questionIdSuffix(value) {
  return cleanQuestionId(value).match(/(\d+)$/)?.[1] || ''
}

export function buildQuestionLookup(questions) {
  const byId = new Map()
  const bySuffix = new Map()

  for (const question of questions) {
    const id = cleanQuestionId(question?.id)
    if (!id) continue

    const exactKey = id.toUpperCase()
    if (!byId.has(exactKey)) {
      byId.set(exactKey, question)
    } else if (byId.get(exactKey)?.id !== question.id) {
      // IDs are case-insensitive for compatibility, but an ambiguous alias
      // must never silently pick an unrelated question.
      byId.set(exactKey, null)
    }

    const suffix = questionIdSuffix(id)
    if (!suffix) continue
    if (!bySuffix.has(suffix)) {
      bySuffix.set(suffix, question)
    } else if (bySuffix.get(suffix)?.id !== question.id) {
      bySuffix.set(suffix, null)
    }
  }

  return { byId, bySuffix }
}

export function findQuestionByLegacyId(questionLookup, value) {
  const id = cleanQuestionId(value)
  if (!id) return null

  const exact = questionLookup?.byId?.get(id.toUpperCase())
  if (exact) return exact

  const suffix = questionIdSuffix(id)
  if (!suffix) return null
  return questionLookup?.bySuffix?.get(suffix) || null
}

export function findAttemptQuestion(questionLookup, attempt) {
  const candidates = [
    attempt?.question_id,
    attempt?.questionId,
    attempt?.qid,
  ]
  for (const candidate of candidates) {
    const question = findQuestionByLegacyId(questionLookup, candidate)
    if (question) return question
  }
  return null
}

async function allQuestions() {
  const questions = await getQuestions()
  return questions.map(normalizeQuestion)
}

async function questionsFromSource(
  source,
  userId = null,
  includeHidden = false,
) {
  const questions = []
  let page = 1
  while (true) {
    const [batch, total] = await source.listQuestions({
      page,
      size: 500,
      sort: 'level',
      userId,
      includeHidden,
    })
    questions.push(...batch)
    if (!batch.length || questions.length >= total) break
    page += 1
  }
  return questions.map(normalizeQuestion)
}

const localDataSource = {
  async listQuestions({
    levelMin,
    levelMax,
    userId,
    includeHidden = false,
  } = {}) {
    const [questions, hidden] = await Promise.all([
      allQuestions(),
      userId && !includeHidden ? localDataSource.hiddenIds(userId) : [],
    ])
    const hiddenSet = new Set(hidden)
    const items = questions
      .filter((question) => !hiddenSet.has(question.id))
      .filter(
        (question) =>
          isMissing(levelMin) || question.level >= Number(levelMin),
      )
      .filter(
        (question) =>
          isMissing(levelMax) || question.level <= Number(levelMax),
      )
      .sort(
        (left, right) =>
          left.level - right.level || compareText(left.id, right.id),
      )
    return [items, items.length]
  },

  async attemptsOf(userId, limit = 1000) {
    if (!userId) return []
    const attempts = (await getAttempts()).map(normalizeAttempt)
    return attempts
      .sort(
        (left, right) =>
          compareText(right.created_at, left.created_at) ||
          Number(right.id || 0) - Number(left.id || 0),
      )
      .slice(0, limit)
  },

  async masteryLastDays(userId) {
    const [questions, attempts] = await Promise.all([
      allQuestions(),
      localDataSource.attemptsOf(userId, ALL_ATTEMPTS),
    ])
    const questionLookup = buildQuestionLookup(questions)
    const lastDates = {}
    for (const attempt of attempts) {
      const kp = findAttemptQuestion(questionLookup, attempt)?.kp_main
      const key = dateKey(attempt.created_at)
      if (!kp || !key) continue
      if (!(kp in lastDates) || key > lastDates[kp]) lastDates[kp] = key
    }
    const today = localDateKey(now())
    return Object.fromEntries(
      Object.entries(lastDates).map(([kp, key]) => [
        kp,
        Math.max(0, calendarDaysBetween(today, key)),
      ]),
    )
  },

  async wrongKpCounts(userId, withinDays = 30) {
    const [questions, attempts] = await Promise.all([
      allQuestions(),
      localDataSource.attemptsOf(userId, ALL_ATTEMPTS),
    ])
    const questionLookup = buildQuestionLookup(questions)
    let cutoff = null
    if (withinDays !== null && withinDays !== undefined) {
      const date = now()
      const utc = Date.UTC(
        date.getFullYear(),
        date.getMonth(),
        date.getDate() - Math.max(0, Number(withinDays)),
      )
      cutoff = new Date(utc).toISOString().slice(0, 10)
    }
    const counts = {}
    for (const attempt of attempts) {
      if (attempt.result !== 'wrong') continue
      if (cutoff && dateKey(attempt.created_at) < cutoff) continue
      const question = findAttemptQuestion(questionLookup, attempt)
      if (!question) continue
      const groups = []
      if (question.kp_main) groups.push(question.kp_main)
      for (const kp of question.kp_rel) {
        if (kp && !groups.includes(kp)) groups.push(kp)
      }
      for (const kp of groups) counts[kp] = (counts[kp] || 0) + 1
    }
    return counts
  },

  async hiddenIds() {
    const hidden = await getMeta('hiddenQuestionIds')
    return Array.isArray(hidden) ? hidden.map(String) : []
  },

  async getSetting(key) {
    return getMeta(key)
  },

  async loadKps() {
    const questions = await allQuestions()
    const kps = {}
    for (const question of questions) {
      if (question.kp_main) kps[question.kp_main] = {}
      for (const kp of question.kp_rel) kps[kp] = {}
    }
    return kps
  },

  async getDiag(key) {
    const saved = await getMeta(`diag:${key}`)
    return Array.isArray(saved) ? saved.map(String) : null
  },

  async saveDiag(key, ids) {
    return setMeta(`diag:${key}`, ids.map(String))
  },

  async getVisibleQuestion(questionId) {
    const questions = await allQuestions()
    return (
      questions.find((question) => question.id === String(questionId)) || null
    )
  },

  async getQuestion(questionId) {
    return localDataSource.getVisibleQuestion(questionId)
  },

  async addAttempt(userId, questionId, result, errorType, seconds, source) {
    return addAttempt({
      userId: String(userId || LOCAL_USER_ID),
      questionId: String(questionId),
      result,
      errorType,
      seconds,
      source,
      createdAt: now().toISOString(),
    })
  },

  async masteryMap() {
    return getMasteryMap()
  },

  async getMastery(userId, kp) {
    const records = await getMasteryMap()
    return Object.prototype.hasOwnProperty.call(records, kp)
      ? Number(records[kp])
      : null
  },

  async setMastery(userId, kp, value) {
    return setMastery(kp, value)
  },

  async replaceMastery(records) {
    return replaceMastery(records)
  },

  async profile(userId) {
    const [questions, attempts] = await Promise.all([
      allQuestions(),
      localDataSource.attemptsOf(userId, ALL_ATTEMPTS),
    ])
    const questionLookup = buildQuestionLookup(questions)
    const visibleAttempts = attempts
      .map((attempt) => ({
        attempt,
        question: findAttemptQuestion(questionLookup, attempt),
      }))
      .filter((item) => item.question)
    const right = visibleAttempts.filter(
      ({ attempt }) => attempt.result === 'right',
    ).length
    const byLevel = Array.from({ length: 6 }, (_, level) => ({
      level,
      done: 0,
      right: 0,
      correct_rate: null,
    }))
    const topics = []
    const topicMap = {}
    for (const { attempt, question } of visibleAttempts) {
      const level = Number(question?.level)
      if (Number.isInteger(level) && level >= 0 && level < byLevel.length) {
        byLevel[level].done += 1
        if (attempt.result === 'right') byLevel[level].right += 1
      }
      if (!question?.kp_main) continue
      if (!topicMap[question.kp_main]) {
        topicMap[question.kp_main] = {
          kp: question.kp_main,
          attempts: 0,
          right: 0,
          wrong: 0,
        }
        topics.push(topicMap[question.kp_main])
      }
      const topic = topicMap[question.kp_main]
      topic.attempts += 1
      if (attempt.result === 'right') topic.right += 1
      else topic.wrong += 1
    }
    const mastery = await localDataSource.masteryMap(userId)
    for (const topic of topics) {
      topic.mastery = topic.kp in mastery ? mastery[topic.kp] : PRIOR
      topic.correct_rate = topic.attempts
        ? pythonRound(topic.right / topic.attempts, 4)
        : null
    }
    for (const item of byLevel) {
      item.correct_rate = item.done
        ? pythonRound(item.right / item.done, 4)
        : null
    }
    const done = visibleAttempts.length
    return {
      overall: {
        done,
        right,
        correct_rate: done ? pythonRound(right / done, 4) : null,
      },
      topics,
      by_level: byLevel,
    }
  },

  async getUser() {
    return { nickname: '同学' }
  },
}

export function setRecommendationDataSource(dataSource) {
  configuredDataSource = dataSource
}

export function setRecommendationClock(nextClock) {
  clock = typeof nextClock === 'function' ? nextClock : () => new Date(nextClock)
}

export function resetRecommendationClock() {
  clock = () => new Date()
}

function dataSource() {
  return configuredDataSource || localDataSource
}

export function updateMastery(mastery, results, alpha = ALPHA) {
  let value = Number(mastery)
  for (const result of results || []) {
    value += alpha * (Number(result) - value)
  }
  return Math.max(0, Math.min(1, value))
}

export async function userHalfLifeDays(userId) {
  if (!userId) return DEFAULT_HALF_LIFE
  const raw = await dataSource().getSetting(`half_life:${userId}`)
  if (typeof raw !== 'string' && typeof raw !== 'number') {
    return DEFAULT_HALF_LIFE
  }
  const trimmed = String(raw).trim()
  if (!/^[+-]?\d+$/.test(trimmed)) return DEFAULT_HALF_LIFE
  const days = Number.parseInt(trimmed, 10)
  return days >= 1 && days <= 365 ? Number(days) : DEFAULT_HALF_LIFE
}

export function ebbinghausRetention(days, halfLife = null) {
  let half = Number(halfLife ?? DEFAULT_HALF_LIFE)
  if (half <= 0) half = DEFAULT_HALF_LIFE
  const stability = half / Math.log(2)
  return Math.exp(-Math.max(0, Number(days)) / stability)
}

export function effectiveMastery(mastery, days, halfLife = null) {
  if (days === null || days === undefined) return PRIOR
  const value = Number(mastery)
  const factor = ebbinghausRetention(days, halfLife)
  if (value >= PRIOR) return PRIOR + (value - PRIOR) * factor
  return value * factor
}

export async function effectiveMasteryMap(userId) {
  if (!userId) return {}
  const source = dataSource()
  const [raw, lastDays, halfLife] = await Promise.all([
    source.masteryMap(userId),
    source.masteryLastDays(userId),
    userHalfLifeDays(userId),
  ])
  return Object.fromEntries(
    Object.entries(raw).map(([kp, value]) => [
      kp,
      effectiveMastery(value, lastDays[kp], halfLife),
    ]),
  )
}

export function clampN(value) {
  let number
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!/^[+-]?\d+$/.test(trimmed)) return 8
    number = Number.parseInt(trimmed, 10)
  } else {
    number = Math.trunc(Number(value))
  }
  if (!Number.isFinite(number)) return 8
  if (number < 8) return 8
  if (number > 60) return 60
  return number
}

export function predictP(levelEff, mastery) {
  const level = Number(levelEff)
  const safeLevel = Number.isFinite(level) ? level : 3
  const value = Number(mastery === null || mastery === undefined ? 0.5 : mastery)
  return 1 / (1 + Math.exp(1.2 * (safeLevel - (0.5 + 4 * value))))
}

export function _targetLevel(mastery, tag, errorKind, bankMinLevel) {
  let target =
    0.5 +
    4 * Number(mastery) +
    (Object.prototype.hasOwnProperty.call(LEVEL_BIAS, errorKind)
      ? LEVEL_BIAS[errorKind]
      : 0)
  if (tag === 'gap') target -= 0.5
  else if (tag === 'stretch') target += 0.5
  return Math.max(Number(bankMinLevel), Math.min(5, target))
}

async function recentWrong(userId) {
  const out = {}
  if (!userId) return out
  const today = localDateKey(now())
  for (const attempt of await dataSource().attemptsOf(userId, 2000)) {
    if (attempt.result !== 'wrong') continue
    const days = calendarDaysBetween(today, dateKey(attempt.created_at))
    if (days === null || Number.isNaN(days)) continue
    const questionId = attempt.question_id
    if (!(questionId in out) || days < out[questionId]) out[questionId] = days
  }
  return out
}

export { recentWrong as _recentWrong }

async function recentRight(userId, withinDays = 2) {
  const out = new Set()
  if (!userId) return out
  const today = localDateKey(now())
  for (const attempt of await dataSource().attemptsOf(userId, 2000)) {
    if (attempt.result !== 'right') continue
    const days = calendarDaysBetween(today, dateKey(attempt.created_at))
    if (days === null || Number.isNaN(days)) continue
    if (days <= withinDays) out.add(attempt.question_id)
  }
  return out
}

export { recentRight as _recentRight }

async function recentSeen(userId, withinDays = 2) {
  const out = new Set()
  if (!userId) return out
  const today = localDateKey(now())
  for (const attempt of await dataSource().attemptsOf(userId, 2000)) {
    const days = calendarDaysBetween(today, dateKey(attempt.created_at))
    if (days === null || Number.isNaN(days)) continue
    if (days <= withinDays) out.add(attempt.question_id)
  }
  return out
}

export { recentSeen as _recentSeen }

export async function kpGaps(userId) {
  const source = dataSource()
  const [mastery, wrongCounts, freshWrongCounts, kps] = await Promise.all([
    userId ? effectiveMasteryMap(userId) : {},
    userId ? source.wrongKpCounts(userId, 30) : {},
    userId ? source.wrongKpCounts(userId, 7) : {},
    source.loadKps(),
  ])
  const gaps = {}
  for (const kp of Object.keys(kps)) {
    const m = mastery[kp] ?? 0.5
    let gap = 1 - m
    const wrongCount = wrongCounts[kp] || 0
    if (wrongCount) {
      gap = Math.max(gap, Math.min(1, 0.5 + 0.1 * Math.max(0, wrongCount - 1)))
    }
    if (m >= 0.75 && !freshWrongCounts[kp]) {
      gap = Math.min(gap, 1 - m)
    }
    gaps[kp] = pythonRound(gap, 4)
  }
  return gaps
}

export function _dominantError(profile) {
  if (!profile) return null
  const recentTotal = Number.parseInt(profile.recent_total || 0, 10)
  if (
    recentTotal &&
    Number.parseInt(profile.recent_right || 0, 10) > recentTotal / 2
  ) {
    return null
  }
  const total = Number.parseInt(profile.total || 0, 10)
  if (total <= 0) return null
  const qualifying = ['dont_know', 'calc', 'misread'].filter(
    (kind) => Number.parseInt(profile[kind] || 0, 10) / total >= 0.5,
  )
  return qualifying.length === 1 ? qualifying[0] : null
}

async function attemptedQuestionIds(userId) {
  if (!userId) return new Set()
  return new Set(
    (await dataSource().attemptsOf(userId, 2000)).map(
      (attempt) => attempt.question_id,
    ),
  )
}

async function latestResults(userId) {
  const out = {}
  if (!userId) return out
  for (const attempt of await dataSource().attemptsOf(userId, 2000)) {
    if (!Object.prototype.hasOwnProperty.call(out, attempt.question_id)) {
      out[attempt.question_id] = attempt.result
    }
  }
  return out
}

export function _masterySignal(result, viewedSolution) {
  if (result !== 'right') return 0
  return viewedSolution ? 0.5 : 1
}

export async function _recalcMasteryWithConn(userId, kp = null) {
  const source = dataSource()
  const [attempts, questions] = await Promise.all([
    source.attemptsOf(userId, ALL_ATTEMPTS),
    questionsFromSource(source, userId, true),
  ])
  const questionLookup = buildQuestionLookup(questions)
  const signals = {}
  const ordered = [...attempts].sort(
    (left, right) =>
      compareText(left.created_at, right.created_at) ||
      Number(left.id || 0) - Number(right.id || 0),
  )
  for (const attempt of ordered) {
    const question = findAttemptQuestion(questionLookup, attempt)
    if (!question?.kp_main) continue
    if (kp !== null && kp !== undefined && question.kp_main !== kp) continue
    if (!signals[question.kp_main]) signals[question.kp_main] = []
    signals[question.kp_main].push(
      _masterySignal(attempt.result, attempt.viewed_solution),
    )
  }
  if (kp === null || kp === undefined) {
    const records = Object.fromEntries(
      Object.entries(signals).map(([itemKp, values]) => [
        itemKp,
        updateMastery(PRIOR, values, ALPHA),
      ]),
    )
    await source.replaceMastery(records)
  } else {
    if (signals[kp]) {
      const value = updateMastery(PRIOR, signals[kp], ALPHA)
      await source.setMastery(userId, kp, value)
    }
  }
  return Object.keys(signals).sort(compareText)
}

export async function recalcMastery(userId = LOCAL_USER_ID, kp = null) {
  return _recalcMasteryWithConn(userId, kp)
}

export async function masteryMap(userId) {
  return dataSource().masteryMap(userId)
}

export async function getMastery(userId, kp) {
  return dataSource().getMastery(userId, kp)
}

const PROFILE_ERROR_TYPES = {
  dont_know: { key: 'dont_know', label: '不会' },
  calc: { key: 'calc', label: '算错' },
  misread: { key: 'misread', label: '看错题' },
  no_time: { key: 'no_time', label: '没时间' },
}

function profileErrorType(value) {
  const raw = String(value || '').trim().toLowerCase()
  if (['calc', '算错'].includes(raw)) return PROFILE_ERROR_TYPES.calc
  if (['misread', '看错', '看错题'].includes(raw)) {
    return PROFILE_ERROR_TYPES.misread
  }
  if (['no_time', 'no-time', '没时间', '来不及', '时间不够'].includes(raw)) {
    return PROFILE_ERROR_TYPES.no_time
  }
  return PROFILE_ERROR_TYPES.dont_know
}

export async function profileDetails(userId = LOCAL_USER_ID) {
  const source = dataSource()
  const [
    profile,
    recentAttempts,
    questions,
    effectiveMasteryValues,
    rawMastery,
    lastDays,
    halfLifeDays,
  ] = await Promise.all([
    source.profile(userId),
    source.attemptsOf(userId, ALL_ATTEMPTS),
    questionsFromSource(source, userId, true),
    effectiveMasteryMap(userId),
    source.masteryMap(userId),
    source.masteryLastDays(userId),
    userHalfLifeDays(userId),
  ])
  const questionLookup = buildQuestionLookup(questions)
  const topicMap = new Map(
    (profile.topics || []).map((topic) => [topic.kp, { ...topic }]),
  )

  for (const kp of Object.keys(rawMastery)) {
    if (topicMap.has(kp)) continue
    topicMap.set(kp, {
      kp,
      attempts: 0,
      right: 0,
      wrong: 0,
      correct_rate: null,
    })
  }

  const topics = [...topicMap.values()].map((topic) => {
    const question = questions.find((item) => item.kp_main === topic.kp)
    const raw = Number(rawMastery[topic.kp] ?? PRIOR)
    const days = lastDays[topic.kp]
    return {
      ...topic,
      chapter: question?.chapter || '未分类',
      mastery: pythonRound(
        Number(effectiveMasteryValues[topic.kp] ?? PRIOR),
        4,
      ),
      mastery_raw: pythonRound(raw, 4),
      mastery_last_days: days ?? null,
      mastery_7d: pythonRound(
        effectiveMastery(
          raw,
          days === undefined || days === null ? 7 : days + 7,
          halfLifeDays,
        ),
        4,
      ),
      half_life_days: halfLifeDays,
    }
  })

  const orderedAttempts = [...recentAttempts].sort(
    (left, right) =>
      compareText(right.created_at, left.created_at) ||
      Number(right.id || 0) - Number(left.id || 0),
  )
  const recent = orderedAttempts.slice(0, 20).map((attempt) => ({
    ...attempt,
    question: findAttemptQuestion(questionLookup, attempt),
  }))

  const seenWrong = new Set()
  const wrongItems = []
  for (const attempt of orderedAttempts) {
    if (attempt.result !== 'wrong') {
      continue
    }
    const question = findAttemptQuestion(questionLookup, attempt)
    if (!question) continue
    if (seenWrong.has(question.id)) continue
    seenWrong.add(question.id)
    wrongItems.push({
      id: question.id,
      question,
      error_type: profileErrorType(attempt.error_type),
      last_at: attempt.created_at,
    })
  }

  const wrongBook = Object.fromEntries(
    Object.values(PROFILE_ERROR_TYPES).map((type) => [
      type.key,
      { ...type, items: [] },
    ]),
  )
  for (const item of wrongItems) {
    wrongBook[item.error_type.key].items.push(item)
  }

  return {
    user: (await source.getUser(userId))?.nickname || '同学',
    overall: {
      ...profile.overall,
      mastered: topics.filter((topic) => topic.mastery >= 0.6).length,
      wrong: wrongItems.length,
    },
    topics,
    by_level: profile.by_level,
    wrong_book: Object.values(wrongBook),
    recent,
    half_life_days: halfLifeDays,
  }
}

export async function errorTypeProfile(userId) {
  const source = dataSource()
  const [attempts, questions] = await Promise.all([
    source.attemptsOf(userId, ALL_ATTEMPTS),
    questionsFromSource(source, userId, true),
  ])
  const questionLookup = buildQuestionLookup(questions)
  const out = {}
  const ordered = [...attempts].sort(
    (left, right) =>
      compareText(right.created_at, left.created_at) ||
      Number(right.id || 0) - Number(left.id || 0),
  )
  for (const attempt of ordered) {
    const kp = findAttemptQuestion(questionLookup, attempt)?.kp_main
    if (!kp) continue
    if (!out[kp]) {
      out[kp] = {
        calc: 0,
        dont_know: 0,
        misread: 0,
        total: 0,
        recent_right: 0,
        recent_total: 0,
      }
    }
    const item = out[kp]
    if (item.recent_total < 8) {
      item.recent_total += 1
      if (attempt.result === 'right') item.recent_right += 1
    }
    if (attempt.result !== 'wrong' || item.total >= 8) continue
    item.total += 1
    const kind =
      ERROR_TYPE_ALIASES[String(attempt.error_type || '').trim().toLowerCase()]
    if (kind) item[kind] += 1
  }
  return out
}

export async function _candidatePool(
  userId,
  want,
  excludeIds = null,
  masteryOverride = null,
  freshOverride = null,
  daySeed = null,
  poolSizeOverride = null,
) {
  const source = dataSource()
  const requested = want !== null && want !== undefined ? clampN(want) : 8
  const requestedPoolSize = Number(poolSizeOverride)
  const poolSize = poolSizeOverride !== null &&
    poolSizeOverride !== undefined &&
    Number.isFinite(requestedPoolSize)
    ? Math.max(1, Math.min(5000, Math.trunc(requestedPoolSize)))
    : Math.min(100, Math.max(20, 2 * requested))
  const hidden = userId ? new Set(await source.hiddenIds(userId)) : new Set()
  const exclude = new Set(excludeIds || [])
  const rows = []
  let page = 1
  while (true) {
    const [batch, total] = await source.listQuestions({
      page,
      size: 500,
      sort: 'level',
      userId,
      includeHidden: false,
    })
    rows.push(...batch)
    if (!batch.length || rows.length >= total) break
    page += 1
  }
  const mastery =
    masteryOverride !== null && masteryOverride !== undefined
      ? { ...masteryOverride }
      : userId
        ? await effectiveMasteryMap(userId)
        : {}
  const seed = daySeed || localDateKey(now())
  const stableSeed = BigInt(`0x${sha256Hex(String(seed)).slice(0, 16)}`)
  pythonShuffle(rows, new PythonRandom(stableSeed))
  const [wrong, attempted, latest, freshRight, errorProfiles, gaps] =
    await Promise.all([
      recentWrong(userId),
      attemptedQuestionIds(userId),
      latestResults(userId),
      freshOverride !== null
        ? Promise.resolve(new Set(freshOverride))
        : recentRight(userId),
      userId ? errorTypeProfile(userId) : {},
      masteryOverride !== null && masteryOverride !== undefined
        ? source.loadKps().then((allKps) =>
            Object.fromEntries(
              Object.keys(allKps).map((kp) => [
                kp,
                pythonRound(1 - (mastery[kp] ?? 0.5), 4),
              ]),
            ),
          )
        : userId
          ? kpGaps(userId)
          : {},
    ])

  const bankLevels = []
  for (const question of rows) {
    const level = question.level_fit ?? question.level ?? 2
    if (Number.isFinite(Number(level))) bankLevels.push(Number(level))
  }
  const bankMinLevel = bankLevels.length ? Math.min(...bankLevels) : 0
  const scored = []

  for (const question of rows) {
    const questionId = String(question.id)
    if (hidden.has(questionId) || exclude.has(questionId)) continue
    const kp = question.kp_main || ''
    const m = mastery[kp] ?? 0.5
    let mUp = 0
    for (const rel of question.kp_rel || []) {
      mUp = Math.max(mUp, mastery[rel] ?? 0.5)
    }
    const levelEff = question.level_fit ?? question.level ?? 2
    const p = predictP(levelEff, m)
    let tag = 'review'
    let boost = 0
    if (kp && m >= 0.7) tag = 'stretch'
    if (questionId in wrong && wrong[questionId] <= 21) {
      tag = 'review'
      boost += 0.35 - 0.01 * wrong[questionId]
    }
    if (m < 0.4 || (gaps[kp] ?? 0.5) >= 0.6) {
      tag = 'gap'
      boost += 0.45 - m * 0.3
    }
    const errorKind = _dominantError(errorProfiles[kp])
    const targetLevel = _targetLevel(m, tag, errorKind, bankMinLevel)
    const distance = Math.abs(Number(levelEff) - targetLevel)
    const fitBonus = Math.max(0, 1 - distance / 2.5)
    const jitter =
      (Number.parseInt(sha256Hex(`${questionId}${seed}`).slice(0, 8), 16) %
        7) *
      0.045
    let score = boost + 0.7 * fitBonus + 0.15 * (1 - m) + jitter
    if (freshRight.has(questionId)) score -= 0.65
    if (Object.prototype.hasOwnProperty.call(FRESH_WEIGHT, errorKind) &&
        !attempted.has(questionId)) {
      score *= 1 + FRESH_WEIGHT[errorKind]
    }
    if (mUp && tag === 'gap') score += 0.05
    const item = {
      id: questionId,
      kp,
      type: String(question.type || ''),
      level: question.level,
      level_fit: question.level_fit,
      source: String(question.source || ''),
      stem: Array.from(String(question.stem || '')).slice(0, 80).join(''),
      p_correct: pythonRound(p, 3),
      tag,
      score: pythonRound(score, 4),
    }
    if (
      errorKind &&
      (!attempted.has(questionId) || latest[questionId] === 'wrong')
    ) {
      item.reason = ERROR_REASON[errorKind]
    }
    scored.push({ score, item, errorKind })
  }

  scored.sort(
    (left, right) =>
      right.score - left.score || compareText(left.item.id, right.item.id),
  )
  const picked = scored.slice(0, poolSize)
  const out = picked.map(({ score, item, errorKind }) => {
    const candidate = { ...item }
    candidate._rank_score = score
    if (errorKind) candidate._error_kind = errorKind
    delete candidate.score
    return candidate
  })
  return [out, scored.length]
}

export async function buildCandidates(
  userId,
  want = 8,
  masteryOverride = null,
  freshOverride = null,
  daySeed = null,
) {
  const [candidates] = await _candidatePool(
    userId,
    want,
    null,
    masteryOverride,
    freshOverride,
    daySeed,
  )
  return candidates.map((candidate) => {
    const copy = { ...candidate }
    delete copy._rank_score
    delete copy._error_kind
    return copy
  })
}

export async function practicePlan(userId, n = 8, opts = {}) {
  const {
    types = null,
    levels = null,
    sourceKw = '',
    order = '',
  } = opts || {}
  const count = clampN(n)
  const hasOptions = Boolean(
    (Array.isArray(types) && types.length) ||
    (Array.isArray(levels) && levels.length) ||
    String(sourceKw || '').trim() ||
    order,
  )
  const [poolCandidates, total] = await _candidatePool(
    userId,
    count,
    null,
    null,
    null,
    null,
    hasOptions ? 5000 : null,
  )
  void total
  const typeSet = Array.isArray(types) && types.length
    ? new Set(types.map((value) => String(value)))
    : null
  const levelSet = Array.isArray(levels) && levels.length
    ? new Set(levels.map((value) => Number(value)).filter(Number.isFinite))
    : null
  const sourceFilter = String(sourceKw || '').trim()
  const candidates = poolCandidates.filter((candidate) => {
    if (typeSet && !typeSet.has(String(candidate.type || ''))) return false
    if (levelSet && !levelSet.has(Number(candidate.level))) return false
    if (
      sourceFilter &&
      !String(candidate.source || '').includes(sourceFilter)
    ) {
      return false
    }
    return true
  })
  const seen = await recentSeen(userId)
  const tagOrder = { gap: 0, review: 1, stretch: 2 }
  const ranked = [...candidates].sort((left, right) => {
    const leftOrder = tagOrder[left.tag] ?? 3
    const rightOrder = tagOrder[right.tag] ?? 3
    if (leftOrder !== rightOrder) return leftOrder - rightOrder
    const leftKey = left._error_kind
      ? -left._rank_score
      : Math.abs(left.p_correct - 0.7) + (seen.has(left.id) ? 0.25 : 0)
    const rightKey = right._error_kind
      ? -right._rank_score
      : Math.abs(right.p_correct - 0.7) + (seen.has(right.id) ? 0.25 : 0)
    return leftKey - rightKey
  })
  let picked
  if (order === 'asc') {
    const buckets = new Map()
    for (const candidate of ranked) {
      const level = Number(candidate.level) || 0
      if (!buckets.has(level)) buckets.set(level, [])
      buckets.get(level).push(candidate)
    }
    picked = []
    const keys = [...buckets.keys()].sort((left, right) => left - right)
    while (picked.length < count && keys.length) {
      let progressed = false
      for (const level of keys) {
        const bucket = buckets.get(level)
        if (!bucket || !bucket.length) continue
        picked.push(bucket.shift())
        progressed = true
        if (picked.length >= count) break
      }
      if (!progressed) break
    }
    picked.sort(
      (left, right) =>
        (Number(left.level) || 0) - (Number(right.level) || 0),
    )
  } else {
    picked = ranked.slice(0, count)
  }
  const cleanCandidates = candidates.map((candidate) => {
    const copy = { ...candidate }
    delete copy._rank_score
    delete copy._error_kind
    return copy
  })
  const cleanPicked = picked.map((candidate) => {
    const copy = { ...candidate }
    delete copy._rank_score
    delete copy._error_kind
    return copy
  })
  const shortfall = picked.length < count
  return {
    n: count,
    candidates: cleanCandidates,
    practice: cleanPicked,
    shortfall,
    available: picked.length,
    mode: 'rules',
    fallback: true,
    filters: { types, levels, sourceKw, order },
  }
}

export async function difficultyTargets(practice, userId) {
  const source = dataSource()
  const [mastery, profiles, questions] = await Promise.all([
    userId ? effectiveMasteryMap(userId) : {},
    userId ? errorTypeProfile(userId) : {},
    source.listQuestions({ page: 1, size: 500, sort: 'level', userId }),
  ])
  const levels = questions[0]
    .map((question) => Number(question.level_fit ?? question.level ?? 2))
    .filter(Number.isFinite)
  const bankMinLevel = levels.length ? Math.min(...levels) : 0
  return Object.fromEntries(
    practice.practice.map((item) => {
      const m = mastery[item.kp] ?? 0.5
      const errorKind = _dominantError(profiles[item.kp])
      return [
        item.id,
        _targetLevel(m, item.tag, errorKind, bankMinLevel),
      ]
    }),
  )
}

export async function diagnosticIds(userId) {
  const source = dataSource()
  let key
  let saved = null
  if (!userId) {
    key = `anon-${Math.random()}`
  } else {
    key = String(userId)
    saved = await source.getDiag(key)
  }
  if (saved) {
    const rows = await Promise.all(
      saved.map((questionId) => source.getVisibleQuestion(questionId)),
    )
    if (rows.every(Boolean)) return rows
  }
  const [pool] = await source.listQuestions({
    page: 1,
    size: 500,
    sort: 'level',
    levelMin: 1,
    levelMax: 3,
    userId,
  })
  const byKp = {}
  for (const question of pool) {
    const kp = question.kp_main || ''
    if (!byKp[kp]) byKp[kp] = []
    byKp[kp].push(question)
  }
  const random = await pythonRandomFromString(
    `diag-${key}-${localDateKey(now())}`,
  )
  const kps = Object.keys(byKp)
  pythonShuffle(kps, random)
  const picked = []
  for (const kp of kps) {
    if (picked.length >= 12) break
    const choices = byKp[kp]
    picked.push(choices[pythonRandBelow(random, choices.length)])
  }
  if (picked.length < 12) {
    const rest = pool.filter((question) => !picked.includes(question))
    pythonShuffle(rest, random)
    picked.push(...rest.slice(0, 12 - picked.length))
  }
  const ids = picked.map((question) => question.id).slice(0, 12)
  if (userId) await source.saveDiag(key, ids)
  return (
    await Promise.all(ids.map((questionId) => source.getVisibleQuestion(questionId)))
  ).filter(Boolean)
}

export async function applyDiagnostic(userId, answers) {
  const source = dataSource()
  const output = []
  const grouped = {}
  for (const answer of answers || []) {
    const question = await source.getVisibleQuestion(answer?.question_id)
    if (!question) continue
    const kp = question.kp_main || question.kp
    if (!kp) continue
    const result = answer?.result === 'right' ? 'right' : 'wrong'
    if (!grouped[kp]) grouped[kp] = []
    grouped[kp].push(result === 'right' ? 1 : 0)
    await source.addAttempt(
      userId,
      question.id,
      result,
      result === 'right' ? 'none' : 'dont_know',
      0,
      'diagnostic',
    )
  }
  for (const [kp, results] of Object.entries(grouped)) {
    const current = await source.getMastery(userId, kp)
    const mastery = updateMastery(current === null ? 0.5 : current, results)
    await source.setMastery(userId, kp, mastery)
    output.push({ kp, mastery: pythonRound(mastery, 4) })
  }
  return output
}

export async function profileSummary(userId) {
  const source = dataSource()
  const [profile, user, attempts, questions] = await Promise.all([
    source.profile(userId),
    userId ? source.getUser(userId) : null,
    userId ? source.attemptsOf(userId, 200) : [],
    questionsFromSource(source, userId),
  ])
  const questionLookup = buildQuestionLookup(questions)
  const errors = new Map()
  for (const attempt of attempts) {
    if (attempt.result !== 'wrong') continue
    const kp = findAttemptQuestion(questionLookup, attempt)?.kp_main || '未知'
    const errorType = attempt.error_type || 'none'
    const key = `${kp}\u0000${errorType}`
    errors.set(key, (errors.get(key) || 0) + 1)
  }
  const recent = [...errors.entries()]
    .map(([key, count]) => {
      const [kp, errorType] = key.split('\u0000')
      return { kp, error_type: errorType, cnt: count }
    })
    .sort((left, right) => right.cnt - left.cnt)
    .slice(0, 5)
  return {
    user: user?.nickname || '同学',
    topics: (profile.topics || []).slice(0, 12).map((topic) => ({
      kp: topic.kp,
      mastery: topic.mastery,
      attempts: topic.attempts,
      wrong: topic.wrong,
    })),
    recent_errors: recent,
    questions_asked: [],
    n_done: profile.overall.done,
    overall: profile.overall,
    by_level: profile.by_level,
  }
}

export async function simulateThreeDays(userId = 'mock01') {
  const source = dataSource()
  const mastery = userId ? { ...(await source.masteryMap(userId)) } : {}
  const doneRight = new Set()
  let previous = (
    await buildCandidates(userId, 20, mastery, doneRight, 'sim-day1')
  )
    .slice(0, 20)
    .map((candidate) => candidate.id)
  const overlaps = []
  for (let day = 0; day < 2; day += 1) {
    for (const questionId of previous) {
      const question = await source.getQuestion(questionId)
      if (!question) continue
      const kp = question.kp_main || question.kp
      if (!kp) continue
      const level = question.level_fit ?? question.level ?? 2
      const p = predictP(level, mastery[kp] ?? 0.5)
      const result = p > 0.55 ? 1 : 0
      mastery[kp] = updateMastery(mastery[kp] ?? 0.5, [result])
      doneRight.add(questionId)
    }
    const candidates = await buildCandidates(
      userId,
      20,
      mastery,
      doneRight,
      `sim-day${day + 2}`,
    )
    const current = candidates.slice(0, 20).map((candidate) => candidate.id)
    if (previous.length && current.length) {
      const currentSet = new Set(current)
      overlaps.push(
        previous.filter((questionId) => currentSet.has(questionId)).length /
          previous.length,
      )
    }
    previous = current
  }
  const rate = overlaps.length
    ? overlaps.reduce((sum, value) => sum + value, 0) / overlaps.length
    : 0
  return { repeat_rate: pythonRound(rate, 3), days: overlaps.length + 1 }
}

export function pythonRound(value, digits = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return number
  if (number === 0) return number
  const negative = number < 0
  const magnitude = Math.abs(number)
  const view = new DataView(new ArrayBuffer(8))
  view.setFloat64(0, magnitude, false)
  const high = view.getUint32(0, false)
  const low = view.getUint32(4, false)
  const exponentBits = (high >>> 20) & 0x7ff
  if (exponentBits === 0x7ff) return number
  let mantissa
  let exponent
  if (exponentBits === 0) {
    mantissa = (BigInt(high & 0xfffff) << 32n) | BigInt(low)
    exponent = 1 - 1023 - 52
  } else {
    mantissa =
      (BigInt((high & 0xfffff) | 0x100000) << 32n) | BigInt(low)
    exponent = exponentBits - 1023 - 52
  }
  let numerator = mantissa * 5n ** BigInt(digits)
  const binaryExponent = exponent + digits
  let rounded
  if (binaryExponent >= 0) {
    rounded = numerator << BigInt(binaryExponent)
  } else {
    const shift = BigInt(-binaryExponent)
    const denominator = 1n << shift
    let quotient = numerator / denominator
    const remainder = numerator % denominator
    const half = denominator / 2n
    if (remainder > half || (remainder === half && quotient % 2n === 1n)) {
      quotient += 1n
    }
    rounded = quotient
  }
  const result = Number(rounded) / 10 ** digits
  return negative ? -result : result
}

function sha256Hex(input) {
  const bytes = new TextEncoder().encode(String(input))
  const bitLength = BigInt(bytes.length) * 8n
  const paddedLength = Math.ceil((bytes.length + 9) / 64) * 64
  const padded = new Uint8Array(paddedLength)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  for (let index = 0; index < 8; index += 1) {
    padded[paddedLength - 1 - index] = Number(
      (bitLength >> BigInt(index * 8)) & 0xffn,
    )
  }
  const constants = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b,
    0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7,
    0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152,
    0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
    0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
    0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f,
    0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]
  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f,
    0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]
  const rotateRight = (value, bits) =>
    (value >>> bits) | (value << (32 - bits))
  const words = new Uint32Array(64)
  for (let offset = 0; offset < paddedLength; offset += 64) {
    for (let index = 0; index < 16; index += 1) {
      const position = offset + index * 4
      words[index] =
        (padded[position] << 24) |
        (padded[position + 1] << 16) |
        (padded[position + 2] << 8) |
        padded[position + 3]
    }
    for (let index = 16; index < 64; index += 1) {
      const s0 =
        rotateRight(words[index - 15], 7) ^
        rotateRight(words[index - 15], 18) ^
        (words[index - 15] >>> 3)
      const s1 =
        rotateRight(words[index - 2], 17) ^
        rotateRight(words[index - 2], 19) ^
        (words[index - 2] >>> 10)
      words[index] =
        (words[index - 16] + s0 + words[index - 7] + s1) >>> 0
    }
    let [a, b, c, d, e, f, g, h] = hash
    for (let index = 0; index < 64; index += 1) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25)
      const choice = (e & f) ^ (~e & g)
      const temp1 =
        (h + s1 + choice + constants[index] + words[index]) >>> 0
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22)
      const majority = (a & b) ^ (a & c) ^ (b & c)
      const temp2 = (s0 + majority) >>> 0
      h = g
      g = f
      f = e
      e = (d + temp1) >>> 0
      d = c
      c = b
      b = a
      a = (temp1 + temp2) >>> 0
    }
    hash[0] = (hash[0] + a) >>> 0
    hash[1] = (hash[1] + b) >>> 0
    hash[2] = (hash[2] + c) >>> 0
    hash[3] = (hash[3] + d) >>> 0
    hash[4] = (hash[4] + e) >>> 0
    hash[5] = (hash[5] + f) >>> 0
    hash[6] = (hash[6] + g) >>> 0
    hash[7] = (hash[7] + h) >>> 0
  }
  return hash.map((word) => word.toString(16).padStart(8, '0')).join('')
}

class PythonRandom {
  constructor(seed) {
    this.state = new Uint32Array(624)
    this.index = 624
    this.seed(seed)
  }

  seed(seedValue) {
    let value = BigInt(seedValue)
    if (value < 0n) value = -value
    const key = []
    do {
      key.push(Number(value & 0xffffffffn))
      value >>= 32n
    } while (value > 0n)
    const mt = this.state
    mt[0] = 19650218
    for (let index = 1; index < 624; index += 1) {
      mt[index] =
        (Math.imul(mt[index - 1] ^ (mt[index - 1] >>> 30), 1812433253) +
          index) >>>
        0
    }
    let index = 1
    let keyIndex = 0
    for (let count = Math.max(624, key.length); count > 0; count -= 1) {
      mt[index] =
        ((mt[index] ^
          Math.imul(mt[index - 1] ^ (mt[index - 1] >>> 30), 1664525)) +
          key[keyIndex] +
          keyIndex) >>>
        0
      index += 1
      keyIndex += 1
      if (index >= 624) {
        mt[0] = mt[623]
        index = 1
      }
      if (keyIndex >= key.length) keyIndex = 0
    }
    for (let count = 623; count > 0; count -= 1) {
      mt[index] =
        ((mt[index] ^
          Math.imul(mt[index - 1] ^ (mt[index - 1] >>> 30), 1566083941)) -
          index) >>>
        0
      index += 1
      if (index >= 624) {
        mt[0] = mt[623]
        index = 1
      }
    }
    mt[0] = 0x80000000
  }

  twist() {
    for (let index = 0; index < 624; index += 1) {
      const value =
        (this.state[index] & UPPER_MASK) |
        (this.state[(index + 1) % 624] & LOWER_MASK)
      this.state[index] =
        (this.state[(index + 397) % 624] ^
          (value >>> 1) ^
          (value & 1 ? MATRIX_A : 0)) >>>
        0
    }
    this.index = 0
  }

  uint32() {
    if (this.index >= 624) this.twist()
    let value = this.state[this.index]
    this.index += 1
    value ^= value >>> 11
    value ^= (value << 7) & 0x9d2c5680
    value ^= (value << 15) & 0xefc60000
    value ^= value >>> 18
    return value >>> 0
  }

  getrandbits(bits) {
    if (bits <= 0) return 0
    if (bits <= 32) return this.uint32() >>> (32 - bits)
    let value = 0n
    let remaining = bits
    while (remaining > 0) {
      const take = Math.min(32, remaining)
      value = (value << BigInt(take)) | BigInt(this.uint32() >>> (32 - take))
      remaining -= take
    }
    return value
  }

  randBelow(bound) {
    const bitLength = Math.floor(Math.log2(bound)) + 1
    let value = this.getrandbits(bitLength)
    while (value >= BigInt(bound)) value = this.getrandbits(bitLength)
    return Number(value)
  }
}

function pythonRandBelow(random, bound) {
  return random.randBelow(bound)
}

function pythonShuffle(values, random) {
  for (let index = values.length - 1; index > 0; index -= 1) {
    const other = random.randBelow(index + 1)
    const temporary = values[index]
    values[index] = values[other]
    values[other] = temporary
  }
}

async function pythonRandomFromString(value) {
  const bytes = new TextEncoder().encode(String(value))
  const digest = new Uint8Array(
    await crypto.subtle.digest('SHA-512', bytes),
  )
  const combined = new Uint8Array(bytes.length + digest.length)
  combined.set(bytes)
  combined.set(digest, bytes.length)
  let seed = 0n
  for (const byte of combined) seed = (seed << 8n) | BigInt(byte)
  return new PythonRandom(seed)
}

export const _pythonRandom = {
  fromInt(seed) {
    return new PythonRandom(seed)
  },
  shuffle: pythonShuffle,
}
