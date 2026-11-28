import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = resolve(projectRoot, 'dist')
const artifactDir = resolve(projectRoot, '.qa')
const previewPort = 4176
const cdpPort = 9225
const appUrl = `http://127.0.0.1:${previewPort}/`
const endpoint = 'https://api.deepseek.com/chat/completions'
const chromePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

if (!chromePath) throw new Error('没有找到可用于 CORS 测试的 Chrome 或 Edge')
if (!existsSync(resolve(buildDir, 'index.html'))) {
  throw new Error('请先构建 dist')
}

mkdirSync(artifactDir, { recursive: true })
const chromeProfile = mkdtempSync(join(tmpdir(), 'gaoshu-cors-'))
const preview = spawn(
  process.execPath,
  [
    resolve(projectRoot, 'node_modules/vite/bin/vite.js'),
    'preview',
    '--outDir',
    buildDir,
    '--host',
    '127.0.0.1',
    '--port',
    String(previewPort),
    '--strictPort',
  ],
  {
    cwd: projectRoot,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  },
)
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${chromeProfile}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-extensions',
    '--disable-gpu',
    'about:blank',
  ],
  { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] },
)

let previewOutput = ''
let chromeOutput = ''
preview.stdout.on('data', (chunk) => {
  previewOutput += chunk.toString()
})
preview.stderr.on('data', (chunk) => {
  previewOutput += chunk.toString()
})
chrome.stderr.on('data', (chunk) => {
  chromeOutput += chunk.toString()
})

async function pollJson(url) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return response.json()
    } catch {
      // Preview 或 Chrome DevTools 尚未就绪。
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 20))
  }
  throw new Error(`等待浏览器启动失败：${previewOutput}\n${chromeOutput}`)
}

for (let attempt = 0; attempt < 300; attempt += 1) {
  try {
    const response = await fetch(appUrl)
    if (response.ok) break
  } catch {
    // Vite Preview 尚未开始监听。
  }
  if (attempt === 299) {
    throw new Error(`Vite Preview 启动失败：${previewOutput}`)
  }
  await new Promise((resolveWait) => setTimeout(resolveWait, 20))
}
const targets = await pollJson(`http://127.0.0.1:${cdpPort}/json/list`)
const target = targets.find((item) => item.type === 'page')
if (!target) throw new Error('没有找到可用的浏览器页面')

const socket = new WebSocket(target.webSocketDebuggerUrl)
await new Promise((resolveOpen, rejectOpen) => {
  socket.addEventListener('open', resolveOpen, { once: true })
  socket.addEventListener('error', rejectOpen, { once: true })
})

let nextId = 0
const pending = new Map()
const eventWaiters = new Map()
const networkEvents = []
const logEvents = []

socket.addEventListener('message', (event) => {
  const message = JSON.parse(event.data)
  if (message.id) {
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
    else waiter.resolve(message.result)
    return
  }

  if (message.method === 'Network.responseReceived') {
    networkEvents.push(message.params)
  } else if (message.method === 'Network.loadingFailed') {
    networkEvents.push(message.params)
  } else if (message.method === 'Log.entryAdded') {
    logEvents.push(message.params)
  }

  const waiters = eventWaiters.get(message.method)
  if (!waiters?.length) return
  waiters.shift().resolve(message.params)
})

function send(method, params = {}) {
  return new Promise((resolveSend, rejectSend) => {
    const id = ++nextId
    pending.set(id, { resolve: resolveSend, reject: rejectSend })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

function waitForEvent(method, timeoutMs = 15000) {
  return new Promise((resolveWait, rejectWait) => {
    const timer = setTimeout(
      () => rejectWait(new Error(`等待 ${method} 超时`)),
      timeoutMs,
    )
    if (!eventWaiters.has(method)) eventWaiters.set(method, [])
    eventWaiters.get(method).push({
      resolve: (params) => {
        clearTimeout(timer)
        resolveWait(params)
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
    throw new Error(
      result.exceptionDetails.exception?.description ||
        result.exceptionDetails.text,
    )
  }
  return result.result.value
}

let report
try {
  await send('Page.enable')
  await send('Network.enable')
  await send('Runtime.enable')
  await send('Log.enable')

  const loaded = waitForEvent('Page.loadEventFired')
  await send('Page.navigate', { url: appUrl })
  await loaded

  const fetchResult = await evaluate(`(async () => {
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 15000)
    try {
      const response = await fetch(${JSON.stringify(endpoint)}, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer cors-test-not-a-real-key',
        },
        body: JSON.stringify({
          model: 'deepseek-chat',
          messages: [{ role: 'user', content: 'Reply with OK.' }],
          stream: false,
          max_tokens: 1,
        }),
      })
      const text = await response.text()
      return {
        completed: true,
        status: response.status,
        statusText: response.statusText,
        responseType: response.type,
        accessControlAllowOrigin:
          response.headers.get('access-control-allow-origin'),
        bodyPrefix: text.slice(0, 240),
      }
    } catch (error) {
      return {
        completed: false,
        errorName: error?.name || '',
        errorMessage: error?.message || String(error),
      }
    } finally {
      clearTimeout(timeout)
    }
  })()`)

  const requestEvents = networkEvents.filter((event) => {
    const url = event.response?.url || event.requestId
    return typeof url === 'string' && url.includes('api.deepseek.com')
  })
  const relevantLogs = logEvents
    .map((entry) => entry.entry)
    .filter((entry) => String(entry?.text || '').includes('CORS'))
    .map((entry) => ({
      level: entry.level,
      text: entry.text,
      url: entry.url || '',
    }))
  const responseEvent = requestEvents.find(
    (event) => event.response?.url === endpoint,
  )
  const failureEvent = requestEvents.find((event) => event.errorText)
  const corsBlocked =
    fetchResult.completed !== true ||
    Boolean(failureEvent) ||
    relevantLogs.length > 0

  report = {
    endpoint,
    origin: new URL(appUrl).origin,
    usedCredential: 'fake CORS probe token; no user API key',
    fetched: fetchResult,
    httpStatus:
      fetchResult.status ?? responseEvent?.response?.status ?? null,
    corsBlocked,
    corsAllowedByNetwork: requestEvents.some(
      (event) =>
        event.response?.headers?.['access-control-allow-origin'] ||
        event.response?.headers?.['Access-Control-Allow-Origin'],
    ),
    network: requestEvents.map((event) => ({
      method: event.response ? 'responseReceived' : 'loadingFailed',
      status: event.response?.status ?? null,
      mimeType: event.response?.mimeType ?? null,
      errorText: event.errorText ?? null,
      blockedReason: event.blockedReason ?? null,
      corsErrorStatus: event.corsErrorStatus ?? null,
      accessControlAllowOrigin:
        event.response?.headers?.['access-control-allow-origin'] ??
        event.response?.headers?.['Access-Control-Allow-Origin'] ??
        null,
    })),
    consoleCorsLogs: relevantLogs,
  }

  writeFileSync(
    join(artifactDir, 'cors-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  socket.close()
  if (chrome.exitCode === null) chrome.kill()
  if (preview.exitCode === null) preview.kill()
}
