const DB_NAME = 'gaoshu'
const DB_VERSION = 1

let dbPromise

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

export function openDb() {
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
  const imageUpdates = uniqueQuestions.flatMap((question) => {
    const existing = existingById.get(String(question.id))
    if (!existing) return []
    const nextImages = Array.isArray(question.images)
      ? question.images.map(String).filter(Boolean)
      : []
    const currentImages = Array.isArray(existing.images)
      ? existing.images.map(String).filter(Boolean)
      : []
    if (
      nextImages.length === currentImages.length &&
      nextImages.every((image, index) => image === currentImages[index])
    ) {
      return []
    }
    return [{ id: String(question.id), images: nextImages }]
  })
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
    for (const update of imageUpdates) {
      const request = writeQuestionsStore.get(update.id)
      request.onsuccess = () => {
        const existing = request.result
        if (!existing) return
        // Only refresh the seed-managed image field. Keep local edits to the
        // question body and all practice records intact.
        writeQuestionsStore.put({
          ...existing,
          images: update.images,
          has_image: update.images.length > 0,
        })
      }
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
      imagesUpdated: imageUpdates.length,
      preservedRemote,
      localOnly: beforeCount - preservedRemote,
    }
  } catch (error) {
    try {
      transaction.abort()
    } catch {
      // The transaction may already have aborted after a duplicate id.
    }
    throw new Error(
      `seed merge failed and was rolled back: ${error?.message || 'unknown database error'}`,
    )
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
