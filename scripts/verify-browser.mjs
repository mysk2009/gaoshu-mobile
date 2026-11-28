import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const cdpPort = process.env.CDP_PORT || '9222'
const appUrl = process.env.APP_URL || 'http://127.0.0.1:4173/'
const artifactDir = process.env.QA_DIR || 'D:/_scratch/mobile-qa-20261128'
const cdpBase = `http://127.0.0.1:${cdpPort}`

mkdirSync(artifactDir, { recursive: true })

const targets = await fetch(`${cdpBase}/json/list`).then((response) =>
  response.json(),
)
const target = targets.find((item) => item.type === 'page')
if (!target) throw new Error('没有找到可用的 Chrome 页面')

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true })
  socket.addEventListener('error', reject, { once: true })
})

let nextId = 0
const pending = new Map()
const eventWaiters = new Map()

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)

  if (message.id) {
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)

    if (message.error) {
      waiter.reject(new Error(JSON.stringify(message.error)))
    } else {
      waiter.resolve(message.result)
    }
    return
  }

  const waiters = eventWaiters.get(message.method)
  if (!waiters?.length) return

  const waiter = waiters.shift()
  waiter.resolve(message.params)
})

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, { resolve, reject })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

function waitForEvent(method, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`等待 ${method} 超时`))
    }, timeoutMs)

    if (!eventWaiters.has(method)) eventWaiters.set(method, [])
    eventWaiters.get(method).push({
      resolve: (params) => {
        clearTimeout(timer)
        resolve(params)
      },
    })
  })
}

async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {
    expression,
    awaitPromise: true,
    returnByValue: true,
    userGesture: true,
  })

  if (result.exceptionDetails) {
    const description =
      result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text
    throw new Error(description)
  }

  return result.result.value
}

await send('Page.enable')
await send('Network.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', {
  width: 390,
  height: 844,
  deviceScaleFactor: 1,
  mobile: true,
})

const firstLoad = waitForEvent('Page.loadEventFired')
await send('Page.navigate', { url: appUrl })
await firstLoad

const onlineChecks = await evaluate(`(async () => {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const waitFor = async (predicate, label, frames = 600) => {
    for (let index = 0; index < frames; index += 1) {
      if (await predicate()) return
      await nextFrame()
    }
    throw new Error('等待超时：' + label)
  }

  await waitFor(
    () => document.querySelector('h1')?.textContent.includes('342'),
    '题库计数',
  )

  const registration = await navigator.serviceWorker.ready
  await waitFor(() => navigator.serviceWorker.controller, 'Service Worker 接管页面')

  const database = await new Promise((resolve, reject) => {
    const request = indexedDB.open('gaoshu')
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })

  const storeNames = Array.from(database.objectStoreNames)
  const readTransaction = database.transaction(
    ['questions', 'attempts', 'mastery', 'meta'],
    'readonly',
  )
  const questionsStore = readTransaction.objectStore('questions')
  const attemptsStore = readTransaction.objectStore('attempts')
  const masteryStore = readTransaction.objectStore('mastery')
  const metaStore = readTransaction.objectStore('meta')

  const questionCount = await new Promise((resolve, reject) => {
    const request = questionsStore.count()
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const seeded = await new Promise((resolve, reject) => {
    const request = metaStore.get('seeded')
    request.onsuccess = () => resolve(request.result?.value ?? null)
    request.onerror = () => reject(request.error)
  })

  database.close()

  const cacheNames = await caches.keys()
  const cache = await caches.open('gaoshu-mobile-v1')
  const cachedUrls = (await cache.keys()).map((request) => request.url)
  const chapterCount = document.querySelectorAll('.chapter').length
  const questionCardCount = document.querySelectorAll('.question-card').length

  const firstTrigger = document.querySelector('.question-trigger')
  const previewText = firstTrigger.querySelector('.question-text').textContent
  firstTrigger.click()
  await waitFor(
    () => firstTrigger.getAttribute('aria-expanded') === 'true',
    '题目展开',
  )
  const expandedText = firstTrigger.querySelector('.question-text').textContent
  const panelId = firstTrigger.getAttribute('aria-controls')

  return {
    heading: document.querySelector('h1').textContent,
    chapterCount,
    questionCardCount,
    previewLength: Array.from(previewText).length,
    expanded: firstTrigger.getAttribute('aria-expanded') === 'true',
    expandedTextLonger: Array.from(expandedText).length > Array.from(previewText).length,
    panelExists: Boolean(document.getElementById(panelId)),
    database: {
      name: database.name,
      version: database.version,
      storeNames,
      questionCount,
      seeded,
      attemptsAutoIncrement: attemptsStore.autoIncrement,
      attemptsKeyPath: attemptsStore.keyPath,
      masteryKeyPath: masteryStore.keyPath,
    },
    serviceWorker: {
      registered: Boolean(registration),
      activeState: registration.active?.state,
      controlled: Boolean(navigator.serviceWorker.controller),
      scriptURL: registration.active?.scriptURL,
      cacheNames,
      cachedUrls,
      cachesSeed: cachedUrls.some((url) => url.endsWith('/seed-questions.json')),
      cachesJavaScript: cachedUrls.some((url) => url.endsWith('.js')),
      cachesCss: cachedUrls.some((url) => url.endsWith('.css')),
    },
    online: navigator.onLine,
  }
})()`)

const screenshot = await send('Page.captureScreenshot', {
  format: 'png',
  captureBeyondViewport: false,
})
writeFileSync(
  join(artifactDir, 'mobile-online.png'),
  Buffer.from(screenshot.data, 'base64'),
)

await send('Network.emulateNetworkConditions', {
  offline: true,
  latency: 0,
  downloadThroughput: 0,
  uploadThroughput: 0,
})

const offlineLoad = waitForEvent('Page.loadEventFired')
await send('Page.reload', { ignoreCache: false })
await offlineLoad

const offlineChecks = await evaluate(`(async () => {
  const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
  const waitFor = async (predicate, label, frames = 600) => {
    for (let index = 0; index < frames; index += 1) {
      if (await predicate()) return
      await nextFrame()
    }
    throw new Error('等待超时：' + label)
  }

  await waitFor(
    () => document.querySelector('h1')?.textContent.includes('342'),
    '断网刷新后的题库计数',
  )

  return {
    heading: document.querySelector('h1').textContent,
    chapterCount: document.querySelectorAll('.chapter').length,
    questionCardCount: document.querySelectorAll('.question-card').length,
    online: navigator.onLine,
    controlled: Boolean(navigator.serviceWorker.controller),
  }
})()`)

const offlineScreenshot = await send('Page.captureScreenshot', {
  format: 'png',
  captureBeyondViewport: false,
})
writeFileSync(
  join(artifactDir, 'mobile-offline.png'),
  Buffer.from(offlineScreenshot.data, 'base64'),
)

const report = { onlineChecks, offlineChecks }
writeFileSync(
  join(artifactDir, 'report.json'),
  `${JSON.stringify(report, null, 2)}\n`,
  'utf8',
)

console.log(JSON.stringify(report, null, 2))
socket.close()
