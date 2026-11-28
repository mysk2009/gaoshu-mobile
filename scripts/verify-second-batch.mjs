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
const artifactDir = resolve(projectRoot, '.qa')
const previewPort = 4174
const cdpPort = 9223
const appUrl = `http://127.0.0.1:${previewPort}/`
const cdpBase = `http://127.0.0.1:${cdpPort}`
const chromePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)

if (!chromePath) throw new Error('没有找到可用于验收的 Chrome 或 Edge')
if (!existsSync(resolve(projectRoot, 'dist/index.html'))) {
  throw new Error('请先运行 npm run build')
}

mkdirSync(artifactDir, { recursive: true })
const chromeProfile = mkdtempSync(join(tmpdir(), 'gaoshu-mobile-qa-'))

const preview = spawn(
  process.execPath,
  [
    resolve(projectRoot, 'node_modules/vite/bin/vite.js'),
    'preview',
    '--outDir',
    'dist',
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
console.error('preview-ready')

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
      const response = await fetch(`${cdpBase}/json/list`)
      if (response.ok) return response.json()
    } catch {
      // Chrome 尚未开始监听。
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 25))
  }
  throw new Error('Chrome DevTools 端口启动超时')
}

const targets = await waitForCdp()
console.error('chrome-ready')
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

    if (message.error) {
      waiter.reject(new Error(JSON.stringify(message.error)))
    } else {
      waiter.resolve(message.result)
    }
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
    const timer = setTimeout(() => {
      rejectWait(new Error(`等待 ${method} 超时`))
    }, timeoutMs)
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
    const description =
      result.exceptionDetails.exception?.description ||
      result.exceptionDetails.text
    throw new Error(description)
  }

  return result.result.value
}

const sampleIds = [
  'GS1-01-0082',
  'GS1-01-0334',
  'GS1-01-0903',
  'GS1-01-3017',
  'GS1-05-0683',
  'GS1-05-2430',
  'GS1-05-7169',
  'GS1-06-3861',
  'GS1-07-7469',
  'GS1-07-9770',
]

let report

try {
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
  console.error('app-loaded')

  const online = await evaluate(`(async () => {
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
      '题库计数',
    )
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve, reject) => {
        setTimeout(() => reject(new Error('Service Worker ready 超时')), 20000)
      }),
    ])
    await waitFor(() => navigator.serviceWorker.controller, 'Service Worker 接管')
    await waitFor(async () => {
      const cache = await caches.open('gaoshu-mobile-v2')
      const urls = (await cache.keys()).map((request) => request.url)
      return urls.some((url) => url.endsWith('.woff2'))
        && urls.some((url) => url.endsWith('.css'))
        && urls.some((url) => url.endsWith('.js'))
        && urls.some((url) => url.endsWith('/seed-questions.json'))
    }, '构建资源与 KaTeX 字体入库')

    const cache = await caches.open('gaoshu-mobile-v2')
    const cachedUrls = (await cache.keys()).map((request) => request.url)
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const transaction = database.transaction('attempts', 'readwrite')
    transaction.objectStore('attempts').clear()
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
    })
    database.close()

    const firstTrigger = document.querySelector('.question-trigger')
    firstTrigger.click()
    await waitFor(
      () => Boolean(document.querySelector('.practice-page')),
      '题库点击进入做题页',
    )
    const clickedQuestionId = document.querySelector('.question-id')?.textContent
    location.hash = '/'
    await waitFor(
      () => document.querySelector('h1')?.textContent.includes('342'),
      '返回题库',
    )

    return {
      heading: document.querySelector('h1').textContent,
      controlled: Boolean(navigator.serviceWorker.controller),
      cacheName: 'gaoshu-mobile-v2',
      cachedAssetCount: cachedUrls.length,
      cachedWoff2Count: cachedUrls.filter((url) => url.endsWith('.woff2')).length,
      serviceWorker: registration.active?.state,
      clickedQuestionId,
    }
  })()`)
  console.error('online-checks-ready')

  const precacheState = await evaluate(`(async () => {
    const cache = await caches.open('gaoshu-mobile-v2')
    const keys = (await cache.keys()).map((request) => request.url)
    return {
      controlled: Boolean(navigator.serviceWorker.controller),
      indexCached: Boolean(await cache.match(location.origin + '/index.html')),
      scriptCached: keys.some((url) => url.endsWith('.js')),
      styleCached: keys.some((url) => url.endsWith('.css')),
      fontCount: keys.filter((url) => /\\.(?:woff2?|ttf|otf)$/.test(url)).length,
      keyCount: keys.length,
    }
  })()`)
  console.error('precache-state-ready')

  const formulaSamples = []
  for (const id of sampleIds) {
    formulaSamples.push(await evaluate(`(async () => {
      const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      const waitFor = async (predicate, label, frames = 600) => {
        for (let index = 0; index < frames; index += 1) {
          if (await predicate()) return
          await nextFrame()
        }
        throw new Error('等待超时：' + label)
      }

      location.hash = '/practice/${id}'
      await waitFor(
        () => document.querySelector('.question-id')?.textContent === '${id}',
        '题目 ${id}',
      )

      const solutionToggle = document.querySelector('.solution-toggle')
      solutionToggle?.click()
      await nextFrame()

      return {
        id: '${id}',
        stemKatex: document.querySelectorAll('.stem-block .katex').length,
        stemFallbacks: Array.from(
          document.querySelectorAll('.stem-block .formula-fallback'),
          (node) => node.textContent,
        ),
        solutionKatex: document.querySelectorAll('.solution-body .katex').length,
        solutionFallbacks: Array.from(
          document.querySelectorAll('.solution-body .formula-fallback'),
          (node) => node.textContent,
        ),
      }
    })()`))
    console.error(`formula-checked:${id}`)
  }

  const wrongFlow = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 600) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }
    const readAttempts = async () => {
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open('gaoshu')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const attempts = await new Promise((resolve, reject) => {
        const request = database
          .transaction('attempts', 'readonly')
          .objectStore('attempts')
          .getAll()
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      database.close()
      return attempts
    }

    location.hash = '/practice/GS1-01-0082'
    await waitFor(
      () => document.querySelector('.question-id')?.textContent === 'GS1-01-0082',
      '错误流程题目',
    )

    const textarea = document.querySelector('#answer-input')
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    ).set
    valueSetter.call(textarea, '错误答案')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.primary-button').click()
    await waitFor(
      () => document.querySelector('.result-card.is-wrong'),
      '判错',
    )

    const beforeReason = await readAttempts()
    const reason = Array.from(document.querySelectorAll('.reason-options button'))
      .find((button) => button.textContent === '算错')
    reason.click()
    await waitFor(
      () => document.querySelector('.save-status')?.textContent.includes('已记录'),
      '错因后写库',
    )

    const attempts = await readAttempts()
    return {
      beforeReasonCount: beforeReason.length,
      afterReasonCount: attempts.length,
      record: attempts.at(-1),
      resultText: document.querySelector('.result-heading strong')?.textContent,
      selectedReason: document.querySelector('.reason-options .is-selected')?.textContent,
      standardAnswerKatex: document.querySelectorAll(
        '.standard-answer .katex',
      ).length,
    }
  })()`)
  console.error('wrong-flow-ready')

  const correctFlow = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 600) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    location.hash = '/practice/GS1-01-0532'
    await waitFor(
      () => document.querySelector('.question-id')?.textContent === 'GS1-01-0532',
      '正确流程题目',
    )
    const textarea = document.querySelector('#answer-input')
    const valueSetter = Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      'value',
    ).set
    valueSetter.call(textarea, 'D')
    textarea.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.primary-button').click()
    await waitFor(
      () => document.querySelector('.result-card.is-right'),
      '判对',
    )
    await waitFor(
      () => document.querySelector('.save-status')?.textContent.includes('已记录'),
      '正确后写库',
    )

    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const records = await new Promise((resolve, reject) => {
      const request = database
        .transaction('attempts', 'readonly')
        .objectStore('attempts')
        .getAll()
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    database.close()

    return {
      resultText: document.querySelector('.result-heading strong')?.textContent,
      standardAnswerKatex: document.querySelectorAll(
        '.standard-answer .katex',
      ).length,
      record: records.at(-1),
    }
  })()`)
  console.error('correct-flow-ready')

  const onlineScreenshot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  writeFileSync(
    join(artifactDir, 'practice-online.png'),
    Buffer.from(onlineScreenshot.data, 'base64'),
  )

  preview.kill()
  await new Promise((resolveExit) => {
    if (preview.exitCode !== null) return resolveExit()
    preview.once('exit', resolveExit)
  })
  console.error('preview-stopped')

  await send('Network.emulateNetworkConditions', {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  })

  const offlineLoad = waitForEvent('Page.loadEventFired')
  await send('Page.reload', { ignoreCache: false })
  await offlineLoad

  const offline = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 900) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    try {
      await waitFor(
        () =>
          Boolean(document.querySelector('.practice-page'))
          || document.querySelector('h1')?.textContent.includes('342'),
        '断网应用',
      )
    } catch (error) {
      return {
        loadError: error.message,
        heading: document.querySelector('h1')?.textContent || null,
        online: navigator.onLine,
        controlled: Boolean(navigator.serviceWorker.controller),
        bodyText: document.body?.innerText?.slice(0, 800) || '',
        htmlStart: document.documentElement?.outerHTML?.slice(0, 1200) || '',
      }
    }
    location.hash = '/practice/GS1-05-2430'
    await waitFor(
      () => document.querySelector('.question-id')?.textContent === 'GS1-05-2430',
      '断网公式题',
    )
    document.querySelector('.solution-toggle')?.click()
    await nextFrame()

    const fontFamilies = Array.from(document.fonts, (font) => ({
      family: font.family,
      status: font.status,
    })).filter((font) => font.family.includes('KaTeX'))

    return {
      heading: document.querySelector('h1')?.textContent || null,
      online: navigator.onLine,
      controlled: Boolean(navigator.serviceWorker.controller),
      practiceVisible: Boolean(document.querySelector('.practice-page')),
      stemKatex: document.querySelectorAll('.stem-block .katex').length,
      solutionKatex: document.querySelectorAll('.solution-body .katex').length,
      fallbackCount: document.querySelectorAll('.formula-fallback').length,
      katexMainAvailable: document.fonts.check('16px KaTeX_Main'),
      loadedKatexFonts: fontFamilies.filter((font) => font.status === 'loaded').length,
    }
  })()`)
  console.error('offline-checks-ready')

  const offlineScreenshot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  writeFileSync(
    join(artifactDir, 'practice-offline.png'),
    Buffer.from(offlineScreenshot.data, 'base64'),
  )

  report = {
    online,
    precacheState,
    formulaSamples,
    wrongFlow,
    correctFlow,
    offline,
  }
  writeFileSync(
    join(artifactDir, 'second-batch-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  socket.close()
  if (chrome.exitCode === null) chrome.kill()
  if (preview.exitCode === null) preview.kill()
}
