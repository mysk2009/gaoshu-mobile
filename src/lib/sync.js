import { applyCloudChanges, getMeta } from './localdb'

export const DEFAULT_CLOUD_BASE = 'https://gaoshu-cloud.onrender.com'
const CLOUD_SYNC_STORAGE_KEY = 'gaoshu-cloud-sync'
// Render + Neon 新加坡的云端题库单请求实测需要 20–30 秒，统一留到 60 秒。
const REQUEST_TIMEOUT_MS = 60000
const CHANGE_PAGE_SIZE = 500

class CloudRequestError extends Error {
  constructor(message, status = 0) {
    super(message)
    this.name = 'CloudRequestError'
    this.status = status
  }
}

function normalizeCloudBase(value) {
  const raw = String(value || DEFAULT_CLOUD_BASE).trim()
  let url

  try {
    url = new URL(raw)
  } catch {
    throw new CloudRequestError('云端地址格式不正确，请填写完整的 http(s) 地址')
  }

  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new CloudRequestError('云端地址必须使用 http 或 https')
  }

  url.hash = ''
  url.search = ''
  return url.href.replace(/\/+$/, '')
}

export function readCloudSyncConfig() {
  try {
    const saved = JSON.parse(
      localStorage.getItem(CLOUD_SYNC_STORAGE_KEY) || '{}',
    )
    return {
      base: String(saved?.base || DEFAULT_CLOUD_BASE).trim(),
      classCode: String(saved?.classCode || '').trim().toUpperCase(),
      classSecret: String(saved?.classSecret || '').trim(),
    }
  } catch {
    return {
      base: DEFAULT_CLOUD_BASE,
      classCode: '',
      classSecret: '',
    }
  }
}

export function saveCloudSyncConfig(config) {
  const saved = {
    base: String(config?.base || DEFAULT_CLOUD_BASE).trim(),
    classCode: String(config?.classCode || '').trim().toUpperCase(),
    classSecret: String(config?.classSecret || '').trim(),
  }
  localStorage.setItem(CLOUD_SYNC_STORAGE_KEY, JSON.stringify(saved))
  return saved
}

function endpointRoots(base) {
  const normalized = normalizeCloudBase(base)
  const path = new URL(normalized).pathname.replace(/\/+$/, '')

  if (/\/api$/i.test(path)) return [normalized]
  return [normalized, `${normalized}/api`]
}

function errorDetail(payload) {
  if (!payload || typeof payload !== 'object') return ''
  if (typeof payload.detail === 'string') return payload.detail
  if (typeof payload.message === 'string') return payload.message
  return ''
}

async function fetchJsonFromRoot(root, path, params, classSecret) {
  const url = new URL(path, `${root}/`)
  Object.entries(params).forEach(([key, value]) => {
    url.searchParams.set(key, String(value))
  })

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let response
  let text

  try {
    const headers = { Accept: 'application/json' }
    if (classSecret) headers['X-Class-Secret'] = classSecret
    response = await fetch(url, {
      headers,
      cache: 'no-store',
      signal: controller.signal,
    })
    text = await response.text()
  } catch (error) {
    if (error?.name === 'AbortError') {
      throw new CloudRequestError('连接云端超时，请检查网络后重试')
    }
    throw new CloudRequestError(
      '无法连接云端，请检查网络、云端地址和跨域访问设置',
    )
  } finally {
    clearTimeout(timer)
  }

  let payload
  try {
    payload = text ? JSON.parse(text) : null
  } catch {
    throw new CloudRequestError(
      `云端返回了无法解析的数据（HTTP ${response.status}）`,
      response.status,
    )
  }

  if (!response.ok) {
    const detail = errorDetail(payload)
    throw new CloudRequestError(
      detail
        ? `云端请求失败：${detail}`
        : `云端请求失败（HTTP ${response.status}）`,
      response.status,
    )
  }

  return payload
}

async function fetchCloudJson(base, path, params, classSecret) {
  const roots = endpointRoots(base)
  let lastNotFound

  for (const root of roots) {
    try {
      return await fetchJsonFromRoot(root, path, params, classSecret)
    } catch (error) {
      if (error.status !== 404) throw error
      lastNotFound = error
    }
  }

  throw lastNotFound || new CloudRequestError('云端接口不存在')
}

function parseSeq(value, label) {
  const seq = Number(value)
  if (!Number.isSafeInteger(seq) || seq < 0) {
    throw new CloudRequestError(`${label}格式不正确`)
  }
  return seq
}

function mapCloudQuestion(raw, qid) {
  let payload = raw?.payload
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload)
    } catch {
      throw new CloudRequestError(`题目 ${qid} 的 payload 不是有效 JSON`)
    }
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new CloudRequestError(`题目 ${qid} 缺少完整内容`)
  }

  const id = String(payload.id ?? qid).trim()
  if (id !== qid) {
    throw new CloudRequestError(`题目 ${qid} 的内容 ID 不一致`)
  }

  const stem = String(payload.stem ?? payload.question ?? '').trim()
  if (!stem) throw new CloudRequestError(`题目 ${qid} 缺少题干`)

  const solution = Array.isArray(payload.solution)
    ? payload.solution.map(String)
    : payload.solution
      ? [String(payload.solution)]
      : []
  const level = Number(payload.level ?? payload.difficulty ?? 1)

  return {
    id,
    stem,
    answer: String(payload.answer ?? payload.correct_answer ?? ''),
    solution,
    type: String(payload.type || 'calc'),
    level: Number.isFinite(level) ? level : 1,
    chapter: String(payload.chapter || '未分类'),
    kp: String(payload.kp ?? payload.knowledge_point ?? ''),
    source: String(payload.source || '云端题库'),
    tags: Array.isArray(payload.tags)
      ? payload.tags.map(String).filter(Boolean)
      : [],
  }
}

function mapCloudChange(raw) {
  const seq = parseSeq(raw?.seq, '改动序号')
  const id = String(raw?.qid || '').trim()
  const action = String(raw?.action || '')

  if (!id) throw new CloudRequestError('云端改动缺少 qid')
  if (!['add', 'update', 'remove'].includes(action)) {
    throw new CloudRequestError(`题目 ${id} 的改动类型不受支持`)
  }

  if (action === 'remove') {
    return { seq, id, action }
  }

  return {
    seq,
    id,
    action,
    question: mapCloudQuestion(raw, id),
  }
}

async function downloadChanges({
  base,
  classCode,
  classSecret,
  startSeq,
  targetSeq,
  onProgress,
}) {
  const changes = []
  let cursor = startSeq

  while (cursor < targetSeq) {
    const payload = await fetchCloudJson(
      base,
      'qbank/changes',
      {
        class_code: classCode,
        since: cursor,
        limit: CHANGE_PAGE_SIZE,
      },
      classSecret,
    )
    const rawChanges = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.changes)
        ? payload.changes
        : Array.isArray(payload?.items)
          ? payload.items
          : null

    if (!rawChanges) {
      throw new CloudRequestError('云端改动列表格式不正确')
    }
    if (rawChanges.length === 0) {
      throw new CloudRequestError('云端改动列表不完整，请稍后重试')
    }

    const page = rawChanges.map(mapCloudChange)
    for (const change of page) {
      if (change.seq <= cursor) continue
      changes.push(change)
      cursor = change.seq
    }

    onProgress?.({
      phase: 'downloading',
      fetched: changes.length,
      cloudSeq: targetSeq,
      message: `已拉取 ${changes.length} 条改动`,
    })

    if (cursor >= targetSeq) break
    if (payload?.has_more !== true) {
      throw new CloudRequestError('云端改动尚未拉全，请稍后重试')
    }
  }

  return changes
}

export async function syncCloudQuestions({ config, onProgress }) {
  const base = normalizeCloudBase(config?.base)
  const classCode = String(config?.classCode || '').trim().toUpperCase()
  const classSecret = String(config?.classSecret || '').trim()

  if (!classCode) throw new CloudRequestError('请先填写班级码')
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new CloudRequestError('当前离线，请联网后再同步')
  }

  onProgress?.({
    phase: 'checking',
    message: '正在检查云端题库版本…',
  })

  const localSeq = parseSeq((await getMeta('cloudSeq')) ?? 0, '本地同步序号')
  const seqPayload = await fetchCloudJson(
    base,
    'qbank/seq',
    { class_code: classCode },
    classSecret,
  )
  const cloudSeq = parseSeq(seqPayload?.seq, '云端同步序号')

  if (cloudSeq <= localSeq) {
    return {
      status: 'up-to-date',
      localSeq,
      cloudSeq,
      fetched: 0,
    }
  }

  onProgress?.({
    phase: 'downloading',
    fetched: 0,
    cloudSeq,
    message: `云端有新改动（本地 seq ${localSeq}，云端 seq ${cloudSeq}）`,
  })

  const changes = await downloadChanges({
    base,
    classCode,
    classSecret,
    startSeq: localSeq,
    targetSeq: cloudSeq,
    onProgress,
  })

  if (changes.length === 0) {
    throw new CloudRequestError('云端序号已前进，但没有返回可应用改动')
  }

  onProgress?.({
    phase: 'applying',
    fetched: changes.length,
    cloudSeq,
    message: `正在原子应用 ${changes.length} 条改动…`,
  })

  const result = await applyCloudChanges(changes, cloudSeq)
  onProgress?.({
    phase: 'done',
    fetched: changes.length,
    cloudSeq,
    message: '同步完成',
  })

  return {
    status: 'synced',
    localSeq,
    cloudSeq,
    fetched: changes.length,
    ...result,
  }
}
