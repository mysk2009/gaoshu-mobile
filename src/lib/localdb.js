const DB_NAME = 'gaoshu'
const RECOVERY_DB_NAME = 'gaoshu-recovery-v1'
const DB_VERSION = 1
const REQUIRED_STORES = ['questions', 'attempts', 'mastery', 'meta']

let dbPromise
let memoryDb

function storageError(message, name = 'UnknownError') {
  if (typeof DOMException === 'function') return new DOMException(message, name)
  const error = new Error(message)
  error.name = name
  return error
}

function cloneValue(value) {
  if (value === undefined) return undefined
  if (typeof structuredClone === 'function') return structuredClone(value)
  return JSON.parse(JSON.stringify(value))
}

class MemoryNameList {
  constructor(names = []) {
    this._names = new Set(names)
  }

  contains(name) {
    return this._names.has(name)
  }

  [Symbol.iterator]() {
    return this._names[Symbol.iterator]()
  }
}

class MemoryRequest {
  constructor() {
    this.result = undefined
    this.error = null
    this.onsuccess = null
    this.onerror = null
  }

  succeed(result) {
    this.result = result
    queueMicrotask(() => this.onsuccess?.({ target: this }))
  }

  fail(error) {
    this.error = error
    queueMicrotask(() => this.onerror?.({ target: this }))
  }
}

class MemoryTransaction {
  constructor(db, storeNames, mode) {
    this.db = db
    this.mode = mode
    this.error = null
    this.oncomplete = null
    this.onerror = null
    this.onabort = null
    this.finished = false
    this.commitTimer = 0
    const requested = Array.isArray(storeNames) ? storeNames : [storeNames]
    for (const name of requested) {
      if (!db._stores.has(name)) {
        throw storageError(
          `One of the specified object stores was not found: ${name}`,
          'NotFoundError',
        )
      }
    }
    this.storeNames = requested
    this.touch()
  }

  objectStore(name) {
    if (this.finished) {
      throw storageError('The transaction has finished.', 'TransactionInactiveError')
    }
    if (!this.storeNames.includes(name)) {
      throw storageError(
        `The object store ${name} is not included in the transaction.`,
        'NotFoundError',
      )
    }
    return new MemoryObjectStore(this, this.db._stores.get(name))
  }

  touch() {
    if (this.finished || this._aborting) return
    clearTimeout(this.commitTimer)
    this.commitTimer = setTimeout(() => this._finish(), 0)
  }

  _finish() {
    if (this.finished) return
    this.finished = true
    clearTimeout(this.commitTimer)
    this.oncomplete?.({ target: this })
  }

  _fail(error) {
    if (this.finished || this._aborting) return
    this._aborting = true
    this.error = error
    clearTimeout(this.commitTimer)
    setTimeout(() => {
      if (this.finished) return
      this.finished = true
      this.onerror?.({ target: this })
      this.onabort?.({ target: this })
    }, 0)
  }

  abort() {
    this._fail(storageError('The transaction was aborted.', 'AbortError'))
  }
}

class MemoryObjectStore {
  constructor(transaction, state) {
    this.transaction = transaction
    this.name = state.name
    this.keyPath = state.keyPath
    this.autoIncrement = state.autoIncrement
    this._state = state
  }

  _request(work, writes = false) {
    if (this.transaction.finished || this.transaction._aborting) {
      throw storageError('The transaction has finished.', 'TransactionInactiveError')
    }
    if (writes && this.transaction.mode !== 'readwrite') {
      throw storageError('The transaction is read-only.', 'ReadOnlyError')
    }
    this.transaction.touch()
    const request = new MemoryRequest()
    queueMicrotask(() => {
      try {
        request.succeed(cloneValue(work()))
      } catch (error) {
        request.fail(error)
        this.transaction._fail(error)
      }
    })
    return request
  }

  _keyFor(value, explicitKey) {
    if (this.keyPath) return value?.[this.keyPath]
    return explicitKey
  }

  add(value, explicitKey) {
    return this._request(() => {
      const stored = cloneValue(value)
      let key = this._keyFor(stored, explicitKey)
      if (key === undefined && this.autoIncrement) {
        this._state.nextKey += 1
        key = this._state.nextKey
        if (this.keyPath) stored[this.keyPath] = key
      }
      if (key === undefined || this._state.records.has(key)) {
        throw storageError('A record with the same key already exists.', 'ConstraintError')
      }
      this._state.records.set(key, stored)
      return key
    }, true)
  }

  put(value, explicitKey) {
    return this._request(() => {
      const stored = cloneValue(value)
      let key = this._keyFor(stored, explicitKey)
      if (key === undefined && this.autoIncrement) {
        this._state.nextKey += 1
        key = this._state.nextKey
        if (this.keyPath) stored[this.keyPath] = key
      }
      if (key === undefined) throw storageError('The record has no key.', 'DataError')
      this._state.records.set(key, stored)
      return key
    }, true)
  }

  get(key) {
    return this._request(() => this._state.records.get(key))
  }

  getAll() {
    return this._request(() => [...this._state.records.values()])
  }

  getAllKeys() {
    return this._request(() => [...this._state.records.keys()])
  }

  count() {
    return this._request(() => this._state.records.size)
  }

  delete(key) {
    return this._request(() => {
      this._state.records.delete(key)
    }, true)
  }

  clear() {
    return this._request(() => {
      this._state.records.clear()
    }, true)
  }
}

class MemoryDatabase {
  constructor() {
    this.name = DB_NAME
    this.version = DB_VERSION
    this._closed = false
    this._stores = new Map([
      ['questions', {
        name: 'questions',
        keyPath: 'id',
        autoIncrement: false,
        nextKey: 0,
        records: new Map(),
      }],
      ['attempts', {
        name: 'attempts',
        keyPath: 'id',
        autoIncrement: true,
        nextKey: 0,
        records: new Map(),
      }],
      ['mastery', {
        name: 'mastery',
        keyPath: 'kp',
        autoIncrement: false,
        nextKey: 0,
        records: new Map(),
      }],
      ['meta', {
        name: 'meta',
        keyPath: 'key',
        autoIncrement: false,
        nextKey: 0,
        records: new Map(),
      }],
    ])
    this.objectStoreNames = new MemoryNameList(this._stores.keys())
    this.onversionchange = null
  }

  transaction(storeNames, mode = 'readonly') {
    if (this._closed) {
      throw storageError('The database connection is closing.', 'InvalidStateError')
    }
    return new MemoryTransaction(this, storeNames, mode)
  }

  close() {
    this._closed = true
  }
}

function requestAsPromise(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function transactionAsPromise(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () =>
      reject(transaction.error || new Error('IndexedDB 事务已中止'))
  })
}

function ensureSchema(db, transaction) {
  let questionsStore
  if (!db.objectStoreNames.contains('questions')) {
    questionsStore = db.createObjectStore('questions', { keyPath: 'id' })
  } else {
    questionsStore = transaction.objectStore('questions')
  }
  if (!questionsStore.indexNames.contains('chapter')) {
    questionsStore.createIndex('chapter', 'chapter', { unique: false })
  }
  if (!questionsStore.indexNames.contains('level')) {
    questionsStore.createIndex('level', 'level', { unique: false })
  }
  if (!questionsStore.indexNames.contains('type')) {
    questionsStore.createIndex('type', 'type', { unique: false })
  }

  let attemptsStore
  if (!db.objectStoreNames.contains('attempts')) {
    attemptsStore = db.createObjectStore('attempts', {
      keyPath: 'id',
      autoIncrement: true,
    })
  } else {
    attemptsStore = transaction.objectStore('attempts')
  }
  if (!attemptsStore.indexNames.contains('questionId')) {
    attemptsStore.createIndex('questionId', 'questionId', { unique: false })
  }
  if (!db.objectStoreNames.contains('mastery')) {
    db.createObjectStore('mastery', { keyPath: 'kp' })
  }
  if (!db.objectStoreNames.contains('meta')) {
    db.createObjectStore('meta', { keyPath: 'key' })
  }
}

function isHealthyDatabase(db) {
  if (!REQUIRED_STORES.every((name) => db.objectStoreNames.contains(name))) return false
  try {
    const transaction = db.transaction(['questions', 'attempts'], 'readonly')
    const questions = transaction.objectStore('questions')
    const attempts = transaction.objectStore('attempts')
    return (
      ['chapter', 'level', 'type'].every((name) => questions.indexNames.contains(name)) &&
      attempts.indexNames.contains('questionId')
    )
  } catch {
    return false
  }
}

function openNamedDatabase(name) {
  return new Promise((resolve, reject) => {
    let settled = false
    let request
    const rejectOnce = (error) => {
      if (settled) return
      settled = true
      reject(error)
    }
    try {
      if (!globalThis.indexedDB?.open) {
        rejectOnce(storageError('IndexedDB is not available.', 'InvalidStateError'))
        return
      }
      request = indexedDB.open(name, DB_VERSION)
    } catch (error) {
      rejectOnce(error)
      return
    }

    request.onupgradeneeded = () => {
      ensureSchema(request.result, request.transaction)
    }
    request.onsuccess = () => {
      const db = request.result
      if (settled || !isHealthyDatabase(db)) {
        db.close()
        rejectOnce(storageError('The local question database is incomplete.', 'UnknownError'))
        return
      }
      settled = true
      db.onversionchange = () => {
        db.close()
        if (dbPromise) dbPromise = undefined
      }
      resolve(db)
    }
    request.onerror = () => {
      rejectOnce(request.error || storageError('Unable to open local storage.'))
    }
    request.onblocked = () => {
      rejectOnce(storageError('The local database upgrade is blocked.', 'InvalidStateError'))
    }
  })
}

async function openAvailableDatabase() {
  for (const name of [DB_NAME, RECOVERY_DB_NAME]) {
    try {
      return await openNamedDatabase(name)
    } catch (error) {
      console.warn(`[storage] ${name} unavailable; trying recovery backend`, error)
    }
  }
  if (!memoryDb) memoryDb = new MemoryDatabase()
  console.warn('[storage] using in-memory question database for this session')
  return memoryDb
}

async function readStoreRows(db, storeName) {
  if (!db || db instanceof MemoryDatabase) return []
  try {
    const transaction = db.transaction(storeName, 'readonly')
    const rows = await requestAsPromise(transaction.objectStore(storeName).getAll())
    await transactionAsPromise(transaction)
    return rows
  } catch {
    return []
  }
}

export async function installMemoryLibrary(questions, seedVersion, sourceDb = null) {
  if (!Array.isArray(questions)) {
    throw new TypeError('installMemoryLibrary requires an array')
  }
  const next = new MemoryDatabase()
  const questionRecords = next._stores.get('questions').records
  for (const question of questions) {
    const id = question?.id
    if (id !== null && id !== undefined && id !== '') {
      questionRecords.set(id, cloneValue(question))
    }
  }

  if (sourceDb instanceof MemoryDatabase) {
    for (const name of ['attempts', 'mastery', 'meta']) {
      next._stores.get(name).records = new Map(
        [...sourceDb._stores.get(name).records].map(([key, value]) => [
          key,
          cloneValue(value),
        ]),
      )
    }
  } else {
    const [attempts, mastery, metaRows] = await Promise.all([
      readStoreRows(sourceDb, 'attempts'),
      readStoreRows(sourceDb, 'mastery'),
      readStoreRows(sourceDb, 'meta'),
    ])
    const copiedAttempts = next._stores.get('attempts')
    let nextAttemptKey = 0
    for (const attempt of attempts) {
      const key = attempt?.id
      if (key === undefined) continue
      copiedAttempts.records.set(key, cloneValue(attempt))
      if (Number.isFinite(Number(key))) {
        nextAttemptKey = Math.max(nextAttemptKey, Number(key))
      }
    }
    copiedAttempts.nextKey = nextAttemptKey
    const copiedMastery = next._stores.get('mastery')
    for (const record of mastery) {
      if (record?.kp !== undefined) copiedMastery.records.set(record.kp, cloneValue(record))
    }
    const copiedMeta = next._stores.get('meta')
    for (const row of metaRows) {
      if (row?.key) copiedMeta.records.set(row.key, cloneValue(row))
    }
  }

  const meta = next._stores.get('meta').records
  const now = new Date().toISOString()
  const putMeta = (key, value) => meta.set(key, { key, value })
  putMeta('seeded', 1)
  putMeta('questionCount', questionRecords.size)
  putMeta('seedMergedAt', now)
  if (!meta.has('seededAt')) putMeta('seededAt', now)
  if (seedVersion && typeof seedVersion === 'object') putMeta('seedVersion', seedVersion)

  memoryDb = next
  dbPromise = Promise.resolve(next)
  if (sourceDb && sourceDb !== next) {
    try {
      sourceDb.close()
    } catch {
      // A native connection can finish closing after its aborted transaction.
    }
  }
  return next
}

export function openDb() {
  if (!dbPromise) dbPromise = openAvailableDatabase()
  return dbPromise
}

function legacyOpenDb() {
  if (dbPromise) return dbPromise

  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)

    request.onupgradeneeded = () => {
      const db = request.result
      const transaction = request.transaction

      let questionsStore
      if (!db.objectStoreNames.contains('questions')) {
        questionsStore = db.createObjectStore('questions', { keyPath: 'id' })
      } else {
        questionsStore = transaction.objectStore('questions')
      }

      if (!questionsStore.indexNames.contains('chapter')) {
        questionsStore.createIndex('chapter', 'chapter', { unique: false })
      }
      if (!questionsStore.indexNames.contains('level')) {
        questionsStore.createIndex('level', 'level', { unique: false })
      }
      if (!questionsStore.indexNames.contains('type')) {
        questionsStore.createIndex('type', 'type', { unique: false })
      }

      let attemptsStore
      if (!db.objectStoreNames.contains('attempts')) {
        attemptsStore = db.createObjectStore('attempts', {
          keyPath: 'id',
          autoIncrement: true,
        })
      } else {
        attemptsStore = transaction.objectStore('attempts')
      }

      if (!attemptsStore.indexNames.contains('questionId')) {
        attemptsStore.createIndex('questionId', 'questionId', {
          unique: false,
        })
      }

      if (!db.objectStoreNames.contains('mastery')) {
        db.createObjectStore('mastery', { keyPath: 'kp' })
      }

      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' })
      }
    }

    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        dbPromise = undefined
      }
      resolve(db)
    }
    request.onerror = () => {
      dbPromise = undefined
      reject(request.error)
    }
    request.onblocked = () => {
      dbPromise = undefined
      reject(new Error('数据库升级被其他页面阻塞，请关闭其他页面后重试'))
    }
  })

  return dbPromise
}

export async function putQuestions(list) {
  if (!Array.isArray(list)) {
    throw new TypeError('putQuestions 需要题目数组')
  }

  const db = await openDb()
  const transaction = db.transaction('questions', 'readwrite')
  const store = transaction.objectStore('questions')

  list.forEach((question) => store.put(question))
  await transactionAsPromise(transaction)
  return list.length
}

export async function mergeSeedQuestions(list, seedVersion) {
  if (!Array.isArray(list)) {
    throw new TypeError('mergeSeedQuestions requires an array')
  }
  if (!seedVersion || typeof seedVersion !== 'object') {
    throw new TypeError('mergeSeedQuestions requires seed version metadata')
  }

  const uniqueQuestions = []
  const remoteIds = new Set()
  for (const question of list) {
    const id = String(question?.id || '').trim()
    if (!id || remoteIds.has(id)) continue
    remoteIds.add(id)
    uniqueQuestions.push(question)
  }

  const db = await openDb()
  const readTransaction = db.transaction('questions', 'readonly')
  const questionsStore = readTransaction.objectStore('questions')
  const keysRequest = questionsStore.getAllKeys()
  const valuesRequest = questionsStore.getAll()
  const countRequest = questionsStore.count()
  const [existingKeys, existingQuestions, beforeCount] = await Promise.all([
    requestAsPromise(keysRequest),
    requestAsPromise(valuesRequest),
    requestAsPromise(countRequest),
  ])
  await transactionAsPromise(readTransaction)

  const existingIds = new Set(existingKeys.map(String))
  const existingById = new Map(
    existingQuestions.map((question) => [String(question.id), question]),
  )
  const missing = uniqueQuestions.filter((question) => !existingIds.has(String(question.id)))
  const refreshes = uniqueQuestions.filter((question) => (
    existingIds.has(String(question.id))
  ))
  let preservedRemote = 0
  for (const id of existingIds) {
    if (remoteIds.has(id)) preservedRemote += 1
  }

  const transaction = db.transaction(
    ['questions', 'meta'],
    'readwrite',
  )
  const writeQuestionsStore = transaction.objectStore('questions')
  const metaStore = transaction.objectStore('meta')
  const afterCount = beforeCount + missing.length
  const now = new Date().toISOString()

  try {
    for (const question of missing) {
      // add() aborts instead of overwriting if another tab inserts this id
      // after the read transaction.
      writeQuestionsStore.add(question)
    }
    for (const question of refreshes) {
      const existing = existingById.get(String(question.id))
      // A seed version change is an explicit content refresh. Re-import the
      // complete seed row so fields added in a newer schema reach existing
      // IndexedDB users; local-only fields are preserved.
      writeQuestionsStore.put({
        ...existing,
        ...question,
        has_image: Array.isArray(question.images) && question.images.length > 0,
      })
    }
    metaStore.put({ key: 'seeded', value: 1 })
    metaStore.put({ key: 'questionCount', value: afterCount })
    metaStore.put({ key: 'seedVersion', value: seedVersion })
    metaStore.put({ key: 'seedMergedAt', value: now })
    if (beforeCount === 0) {
      metaStore.put({ key: 'seededAt', value: now })
    }

    await transactionAsPromise(transaction)
    return {
      beforeCount,
      afterCount,
      added: missing.length,
      refreshed: refreshes.length,
      preservedRemote,
      localOnly: beforeCount - preservedRemote,
    }
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // The transaction may already have aborted after a duplicate id.
    }
    const mergedById = new Map(
      existingQuestions.map((question) => [String(question.id), question]),
    )
    for (const question of uniqueQuestions) {
      const id = String(question.id)
      const existing = mergedById.get(id)
      mergedById.set(id, {
        ...(existing || {}),
        ...question,
        has_image: Array.isArray(question.images) && question.images.length > 0,
      })
    }
    await installMemoryLibrary([...mergedById.values()], seedVersion, db)
    console.warn('[storage] database writes failed; continuing from memory', error)
    return {
      beforeCount,
      afterCount: mergedById.size,
      added: missing.length,
      refreshed: refreshes.length,
      preservedRemote,
      localOnly: beforeCount - preservedRemote,
      recovered: 'memory',
    }
  }
}

export async function getQuestions({ chapter, level, type } = {}) {
  const db = await openDb()
  const store = db.transaction('questions', 'readonly').objectStore('questions')
  const questions = await requestAsPromise(store.getAll())

  return questions
    .filter((question) => !chapter || question.chapter === chapter)
    .filter(
      (question) =>
        level === undefined ||
        level === null ||
        level === '' ||
        Number(question.level) === Number(level),
    )
    .filter((question) => !type || question.type === type)
    .sort((a, b) => String(a.id).localeCompare(String(b.id), 'zh-CN'))
}

export async function countQuestions() {
  const db = await openDb()
  const store = db.transaction('questions', 'readonly').objectStore('questions')
  return requestAsPromise(store.count())
}

export async function addAttempt(attempt) {
  const db = await openDb()
  const transaction = db.transaction('attempts', 'readwrite')
  const request = transaction.objectStore('attempts').add(attempt)
  const id = await requestAsPromise(request)
  await transactionAsPromise(transaction)
  return id
}

export async function getAttempts() {
  const db = await openDb()
  const store = db.transaction('attempts', 'readonly').objectStore('attempts')
  return requestAsPromise(store.getAll())
}

export async function getMasteryMap() {
  const db = await openDb()
  const store = db.transaction('mastery', 'readonly').objectStore('mastery')
  const records = await requestAsPromise(store.getAll())
  return Object.fromEntries(records.map((record) => [record.kp, record.value]))
}

export async function setMastery(kp, value) {
  const db = await openDb()
  const transaction = db.transaction('mastery', 'readwrite')
  transaction.objectStore('mastery').put({
    kp,
    value,
    updatedAt: new Date().toISOString(),
  })
  await transactionAsPromise(transaction)
  return value
}

export async function replaceMastery(records) {
  const db = await openDb()
  const transaction = db.transaction('mastery', 'readwrite')
  const store = transaction.objectStore('mastery')
  store.clear()
  for (const [kp, value] of Object.entries(records)) {
    store.put({ kp, value, updatedAt: new Date().toISOString() })
  }
  await transactionAsPromise(transaction)
  return records
}

export async function getMeta(key) {
  const db = await openDb()
  const store = db.transaction('meta', 'readonly').objectStore('meta')
  const record = await requestAsPromise(store.get(key))
  return record ? record.value : null
}

export async function setMeta(key, value) {
  const db = await openDb()
  const transaction = db.transaction('meta', 'readwrite')
  transaction.objectStore('meta').put({ key, value })
  await transactionAsPromise(transaction)
  return value
}

export async function getAllMeta() {
  const db = await openDb()
  const store = db.transaction('meta', 'readonly').objectStore('meta')
  return requestAsPromise(store.getAll())
}

export async function replaceStudentArchive({
  attempts,
  mastery,
  metaRecords,
  metaKeysToClear = [],
}) {
  if (!Array.isArray(attempts) || !Array.isArray(metaRecords)) {
    throw new TypeError('档案恢复数据格式不正确')
  }
  if (!mastery || typeof mastery !== 'object' || Array.isArray(mastery)) {
    throw new TypeError('档案掌握度格式不正确')
  }

  const db = await openDb()
  const transaction = db.transaction(
    ['attempts', 'mastery', 'meta'],
    'readwrite',
  )
  const attemptsStore = transaction.objectStore('attempts')
  const masteryStore = transaction.objectStore('mastery')
  const metaStore = transaction.objectStore('meta')

  try {
    attemptsStore.clear()
    masteryStore.clear()
    for (const key of metaKeysToClear) {
      if (key) metaStore.delete(key)
    }

    for (const attempt of attempts) {
      attemptsStore.put(attempt)
    }
    for (const [kp, value] of Object.entries(mastery)) {
      masteryStore.put({
        kp,
        value,
        updatedAt: new Date().toISOString(),
      })
    }
    for (const record of metaRecords) {
      if (!record?.key) continue
      metaStore.put({ key: record.key, value: record.value })
    }

    await transactionAsPromise(transaction)
    return {
      attempts: attempts.length,
      mastery: Object.keys(mastery).length,
      meta: metaRecords.length,
    }
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // A native IndexedDB error may have already aborted the transaction.
    }
    throw new Error(`恢复档案失败，已回滚：${error?.message || '未知数据库错误'}`)
  }
}

export async function applyCloudChanges(changes, cloudSeq) {
  if (!Array.isArray(changes)) {
    throw new TypeError('applyCloudChanges 需要改动数组')
  }

  const nextSeq = Number(cloudSeq)
  if (!Number.isSafeInteger(nextSeq) || nextSeq < 0) {
    throw new TypeError('cloudSeq 必须是非负整数')
  }

  const db = await openDb()
  const transaction = db.transaction(
    ['questions', 'meta'],
    'readwrite',
  )
  const questionsStore = transaction.objectStore('questions')
  const metaStore = transaction.objectStore('meta')
  const counts = { added: 0, updated: 0, removed: 0 }
  let beforeCount = 0

  try {
    beforeCount = await requestAsPromise(questionsStore.count())

    for (const change of changes) {
      const id = String(change?.id || '').trim()
      if (!id) throw new TypeError('云端改动缺少题目 ID')

      if (change.action === 'remove') {
        const existing = await requestAsPromise(questionsStore.get(id))
        if (existing) {
          questionsStore.delete(id)
          counts.removed += 1
        }
        continue
      }

      if (change.action !== 'add' && change.action !== 'update') {
        throw new TypeError(`不支持的云端改动类型：${change.action}`)
      }

      const question = change.question
      if (!question || question.id !== id) {
        throw new TypeError(`题目 ${id} 的本地字段不完整`)
      }

      const existing = await requestAsPromise(questionsStore.get(id))
      questionsStore.put(question)
      if (existing) {
        counts.updated += 1
      } else {
        counts.added += 1
      }
    }

    const afterCount = await requestAsPromise(questionsStore.count())
    metaStore.put({ key: 'cloudSeq', value: nextSeq })
    await transactionAsPromise(transaction)

    return {
      ...counts,
      beforeCount,
      afterCount,
      cloudSeq: nextSeq,
    }
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // The transaction may already have aborted after a native IndexedDB error.
    }
    throw new Error(
      `同步写库失败，已回滚：${error?.message || '未知数据库错误'}`,
    )
  }
}
