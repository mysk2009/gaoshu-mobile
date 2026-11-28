import { spawn } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = resolve(projectRoot, 'dist')
const artifactDir = resolve(projectRoot, '.qa')
const previewPort = 4175
const cdpPort = 9224
const appUrl = `http://127.0.0.1:${previewPort}/`
const chromePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

if (!chromePath) throw new Error('没有找到可用于验收的 Chrome 或 Edge')
if (!existsSync(resolve(buildDir, 'index.html'))) {
  throw new Error('请先构建 dist')
}

mkdirSync(artifactDir, { recursive: true })
const chromeProfile = mkdtempSync(join(tmpdir(), 'gaoshu-third-batch-'))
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

let previewOutput = ''
preview.stdout.on('data', (chunk) => {
  previewOutput += chunk.toString()
})
preview.stderr.on('data', (chunk) => {
  previewOutput += chunk.toString()
})

async function waitForPreview() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const response = await fetch(appUrl)
      if (response.ok) return
    } catch {
      // Preview 尚未开始监听。
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  throw new Error(`Vite preview 启动失败：${previewOutput}`)
}

await waitForPreview()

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

let chromeOutput = ''
chrome.stderr.on('data', (chunk) => {
  chromeOutput += chunk.toString()
})

async function waitForCdp() {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    try {
      const response = await fetch(
        `http://127.0.0.1:${cdpPort}/json/list`,
      )
      if (response.ok) return response.json()
    } catch {
      // Chrome 尚未开始监听。
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  throw new Error('Chrome DevTools 端口启动超时')
}

const targets = await waitForCdp()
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
  const waiters = eventWaiters.get(message.method)
  if (!waiters?.length) return
  waiters.shift().resolve(message.params)
})

socket.addEventListener('close', () => {
  const error = new Error(`浏览器连接已关闭：${chromeOutput}`)
  pending.forEach((waiter) => waiter.reject(error))
  pending.clear()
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
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  })

  const loaded = waitForEvent('Page.loadEventFired')
  await send('Page.navigate', { url: appUrl })
  await loaded

  const generated = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 900) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    await waitFor(
      () => document.querySelector('h1')?.textContent.includes('342'),
      '题库加载',
    )
    const action = document.querySelector('.hero-primary-action')
    if (!action) throw new Error('题库顶部没有生成练习单按钮')
    action.click()
    await waitFor(
      () => Boolean(document.querySelector('.practice-list-page')),
      '进入练习单页面',
    )
    await waitFor(
      () => document.querySelectorAll('.practice-list-item').length === 8,
      '生成 8 道题',
    )

    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const transaction = database.transaction('meta', 'readonly')
    const plan = await new Promise((resolve, reject) => {
      const request = transaction.objectStore('meta').get('currentPracticePlan')
      request.onsuccess = () => resolve(request.result?.value || null)
      request.onerror = () => reject(request.error)
    })
    database.close()

    return {
      heading: document.querySelector('.practice-list-hero h1')?.textContent,
      progress: document.querySelector('.practice-progress-number strong')?.textContent,
      itemCount: document.querySelectorAll('.practice-list-item').length,
      mode: plan?.mode,
      questionIds: plan?.questionIds || [],
      buttonText: action.textContent.trim(),
    }
  })()`)

  const firstQuestion = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 600) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    document.querySelector('.practice-list-trigger').click()
    await waitFor(
      () => Boolean(document.querySelector('.practice-page')),
      '进入第一道题',
    )
    return {
      id: document.querySelector('.question-id')?.textContent,
      backLabel: document.querySelector('.back-button')?.textContent.trim(),
    }
  })()`)

  const progress = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 900) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    const textarea = document.querySelector('#answer-input')
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    ).set
    valueSetter.call(textarea, '__third_batch_wrong_answer__')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.primary-button').click()
    await waitFor(
      () => Boolean(document.querySelector('.result-card.is-wrong')),
      '判错',
    )
    Array.from(document.querySelectorAll('.reason-options button'))
      .find((button) => button.textContent === '算错')
      .click()
    await waitFor(
      () => !document.querySelector('.plan-return-button')?.disabled,
      '作答写入',
    )
    document.querySelector('.plan-return-button').click()
    await waitFor(
      () => Boolean(document.querySelector('.practice-list-page')),
      '返回练习单',
    )
    await waitFor(
      () => document.querySelector('.practice-progress-number strong')?.textContent === '1/8',
      '练习单进度 1/8',
    )
    return {
      progress: document.querySelector('.practice-progress-number strong')?.textContent,
      firstState: document.querySelector('.practice-state')?.textContent,
    }
  })()`)

  const completed = await evaluate(`(async () => {
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const readPlan = new Promise((resolve, reject) => {
      const request = database
        .transaction('meta', 'readonly')
        .objectStore('meta')
        .get('currentPracticePlan')
      request.onsuccess = () => resolve(request.result.value)
      request.onerror = () => reject(request.error)
    })
    const plan = await readPlan
    const transaction = database.transaction('attempts', 'readwrite')
    const store = transaction.objectStore('attempts')
    plan.questionIds.forEach((questionId, index) => {
      store.add({
        questionId,
        result: index % 3 === 0 ? 'wrong' : 'right',
        errorType: index % 3 === 0 ? 'calc' : 'none',
        seconds: 30,
        createdAt: new Date(Date.now() + 1000 + index).toISOString(),
      })
    })
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
    })
    database.close()
    return { planned: plan.questionIds.length }
  })()`)

  const reloaded = waitForEvent('Page.loadEventFired')
  await send('Page.reload', { ignoreCache: false })
  await reloaded

  const finished = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 900) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }
    await waitFor(
      () => document.querySelector('.practice-progress-number strong')?.textContent === '8/8',
      '全部完成',
    )
    await waitFor(
      () => Boolean(document.querySelector('.practice-summary')),
      '显示结果',
    )
    return {
      heading: document.querySelector('.practice-list-hero h1')?.textContent,
      progress: document.querySelector('.practice-progress-number strong')?.textContent,
      summary: document.querySelector('.practice-summary')?.innerText,
      katexCount: document.querySelectorAll('.practice-list-item .katex').length,
    }
  })()`)

  const screenshot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  writeFileSync(
    join(artifactDir, 'third-batch-practice-list.png'),
    Buffer.from(screenshot.data, 'base64'),
  )

  report = { generated, firstQuestion, progress, completed, finished }
  writeFileSync(
    join(artifactDir, 'third-batch-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  socket.close()
  if (chrome.exitCode === null) chrome.kill()
  if (preview.exitCode === null) preview.kill()
}
