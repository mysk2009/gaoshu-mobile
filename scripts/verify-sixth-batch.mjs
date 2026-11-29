import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const artifactDir = join(rootDir, '.qa', 'sixth-batch')
const pdfDir = join(rootDir, 'output', 'pdf')
const pdfPath = join(pdfDir, 'gaoshu-practice-print-test.pdf')
const chromePath = 'C:/Program Files/Google/Chrome/Application/chrome.exe'
mkdirSync(artifactDir, { recursive: true })
mkdirSync(pdfDir, { recursive: true })

const seed = JSON.parse(
  readFileSync(join(rootDir, 'public', 'seed-questions.json'), 'utf8'),
)
const targetQuestion = seed[0]
const removedQuestion = seed[1]
const targetId = targetQuestion.id
const removedId = removedQuestion.id
const addedId = 'SYNC-TEST-ADD'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function startCloudMock() {
  const state = { seq: 0, changes: [] }
  const requests = []
  const server = createServer((request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    requests.push(`${request.method} ${url.pathname}${url.search}`)
    response.setHeader('Access-Control-Allow-Origin', '*')
    response.setHeader('Access-Control-Allow-Headers', 'X-Class-Secret, Content-Type')
    response.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS')
    response.setHeader('Content-Type', 'application/json; charset=utf-8')

    if (request.method === 'OPTIONS') {
      response.statusCode = 204
      response.end()
      return
    }

    if (url.pathname === '/qbank/seq' || url.pathname === '/api/qbank/seq') {
      response.end(JSON.stringify({ ok: true, seq: state.seq }))
      return
    }

    if (
      url.pathname === '/qbank/changes' ||
      url.pathname === '/api/qbank/changes'
    ) {
      const since = Number(url.searchParams.get('since') || 0)
      const changes = state.changes.filter((change) => change.seq > since)
      response.end(
        JSON.stringify({
          ok: true,
          seq: state.seq,
          changes,
          has_more: false,
        }),
      )
      return
    }

    response.statusCode = 404
    response.end(JSON.stringify({ detail: 'Not Found' }))
  })

  return new Promise((resolveServer, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolveServer({
        url: `http://127.0.0.1:${address.port}`,
        requests,
        setState(next) {
          state.seq = next.seq
          state.changes = next.changes
        },
        close: () => new Promise((done) => server.close(done)),
      })
    })
  })
}

function waitForFile(path, timeoutMs = 20000) {
  return new Promise((resolveWait, reject) => {
    const startedAt = Date.now()
    const poll = () => {
      if (existsSync(path)) {
        resolveWait()
        return
      }
      if (Date.now() - startedAt > timeoutMs) {
        reject(new Error(`等待文件超时：${path}`))
        return
      }
      setTimeout(poll, 100)
    }
    poll()
  })
}

async function waitForHttp(url, timeoutMs = 20000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url)
      if (response.ok) return
    } catch {
      // The preview server is still starting.
    }
    await new Promise((done) => setTimeout(done, 150))
  }
  throw new Error(`等待服务超时：${url}`)
}

function stopProcess(child) {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    })
  } else {
    child.kill('SIGTERM')
  }
}

async function connectCdp(port) {
  let target
  for (let index = 0; index < 200; index += 1) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
      (response) => response.json(),
    )
    target = targets.find(
      (item) => item.type === 'page' && item.url.includes('127.0.0.1:4173'),
    )
    if (target) break
    await new Promise((done) => setTimeout(done, 100))
  }
  if (!target) throw new Error('没有找到应用页面')

  const socket = new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener('open', resolveOpen, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })

  let nextId = 0
  const pending = new Map()
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(event.data)
    if (!message.id) return
    const waiter = pending.get(message.id)
    if (!waiter) return
    pending.delete(message.id)
    if (message.error) waiter.reject(new Error(JSON.stringify(message.error)))
    else waiter.resolve(message.result)
  })

  function send(method, params = {}) {
    return new Promise((resolveSend, reject) => {
      const id = ++nextId
      pending.set(id, { resolve: resolveSend, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    })
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ||
          response.exceptionDetails.text,
      )
    }
    return response.result.value
  }

  return { socket, send, evaluate }
}

async function waitFor(evaluate, expression, label, timeoutMs = 15000) {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await evaluate(`Boolean(${expression})`)) return
    await new Promise((done) => setTimeout(done, 100))
  }
  throw new Error(`等待超时：${label}`)
}

const preview = spawn(
  process.execPath,
  [
    join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js'),
    'preview',
    '--host',
    '127.0.0.1',
    '--port',
    '4173',
    '--strictPort',
  ],
  { cwd: rootDir, windowsHide: true, stdio: 'ignore' },
)
const cloud = await startCloudMock()
const profileDir = mkdtempSync(join(tmpdir(), 'gaoshu-sixth-batch-'))
const chrome = spawn(
  chromePath,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--remote-debugging-port=0',
    `--user-data-dir=${profileDir}`,
    'http://127.0.0.1:4173/',
  ],
  { windowsHide: true, stdio: 'ignore' },
)

let cdp
try {
  await waitForHttp('http://127.0.0.1:4173/')
  const activePortFile = join(profileDir, 'DevToolsActivePort')
  await waitForFile(activePortFile)
  const debugPort = readFileSync(activePortFile, 'utf8').split(/\r?\n/)[0]
  cdp = await connectCdp(debugPort)
  const { send, evaluate } = cdp

  await send('Page.enable')
  await send('Runtime.enable')
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  })
  await waitFor(
    evaluate,
    `document.querySelector('.hero h1')?.textContent.includes('342')`,
    '本地种子题库',
  )

  await evaluate(`location.hash = '/settings'`)
  await waitFor(
    evaluate,
    `document.querySelector('.settings-page h1')?.textContent === '设置'`,
    '设置页',
  )

  const settingsElements = await evaluate(`(() => ({
    heading: document.querySelector('.settings-page h1')?.textContent,
    labels: Array.from(document.querySelectorAll('.cloud-sync-card label > span')).map((node) => node.textContent),
    button: document.querySelector('.cloud-sync-button')?.textContent.trim(),
    defaults: {
      base: document.querySelector('#cloud-base')?.value,
      classCode: document.querySelector('#cloud-class-code')?.value,
      secret: document.querySelector('#cloud-class-secret')?.value,
    },
  }))()`)

  await evaluate(`(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const transaction = db.transaction('questions', 'readwrite')
    const store = transaction.objectStore('questions')
    const original = await new Promise((resolve, reject) => {
      const request = store.get(${JSON.stringify(targetId)})
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    store.put({ ...original, stem: '本地临时修改：$x=999$' })
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onabort = () => reject(transaction.error)
    })
    db.close()
  })()`)

  const firstCloudQuestion = {
    ...clone(targetQuestion),
    stem: '云端增量更新：$\\int_0^1 x^2\\,dx$ 的值是 ____。',
  }
  const addedQuestion = {
    id: addedId,
    stem: '同步新增题：$\\lim_{x\\to 0}\\frac{\\sin x}{x}=$ ____。',
    answer: '$1$',
    solution: ['利用重要极限可得。'],
    type: 'calc',
    level: 2,
    chapter: '同步测试',
    kp: '重要极限',
    source: '第六批自动验收',
    tags: ['sync-test'],
  }
  async function setCloudInputs(base, classCode) {
    await evaluate(`(() => {
      const setValue = (selector, value) => {
        const input = document.querySelector(selector)
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
        setter.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      }
      setValue('#cloud-base', ${JSON.stringify(base)})
      setValue('#cloud-class-code', ${JSON.stringify(classCode)})
    })()`)
  }

  async function clickSync() {
    await evaluate(`document.querySelector('.cloud-sync-button').click()`)
  }

  async function dbState() {
    return evaluate(`(async () => {
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open('gaoshu')
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const transaction = db.transaction(['questions', 'meta'], 'readonly')
      const questions = transaction.objectStore('questions')
      const meta = transaction.objectStore('meta')
      const request = (store, key) => new Promise((resolve, reject) => {
        const current = key === undefined ? store.count() : store.get(key)
        current.onsuccess = () => resolve(current.result)
        current.onerror = () => reject(current.error)
      })
      const [count, cloudSeq, target, added, removed] = await Promise.all([
        request(questions),
        request(meta, 'cloudSeq'),
        request(questions, ${JSON.stringify(targetId)}),
        request(questions, ${JSON.stringify(addedId)}),
        request(questions, ${JSON.stringify(removedId)}),
      ])
      db.close()
      return {
        count,
        cloudSeq: cloudSeq?.value ?? null,
        targetStem: target?.stem ?? null,
        addedExists: Boolean(added),
        removedExists: Boolean(removed),
      }
    })()`)
  }

  cloud.setState({ seq: 0, changes: [] })
  await setCloudInputs(cloud.url, 'TEST01')
  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-result')?.textContent.includes('已是最新')`,
    '空云端已是最新分支',
  )
  const zeroSeqLatestText = await evaluate(
    `document.querySelector('.cloud-sync-result').textContent.replace(/\\s+/g, ' ').trim()`,
  )

  cloud.setState({
    seq: 3,
    changes: [
      { seq: 1, qid: targetId, action: 'update', payload: firstCloudQuestion },
      { seq: 2, qid: addedId, action: 'add', payload: addedQuestion },
      { seq: 3, qid: removedId, action: 'remove', payload: null },
    ],
  })
  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-result')?.textContent.includes('同步完成')`,
    '首次同步结果',
    20000,
  )
  const firstResultText = await evaluate(
    `document.querySelector('.cloud-sync-result').textContent.replace(/\\s+/g, ' ').trim()`,
  )
  const afterFirstSync = await dbState()

  await evaluate(`document.querySelector('.cloud-sync-section').scrollIntoView()`)
  const settingsShot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(
    join(artifactDir, 'settings-sync-success.png'),
    Buffer.from(settingsShot.data, 'base64'),
  )

  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-result')?.textContent.includes('已是最新')`,
    '已是最新分支',
  )
  const latestText = await evaluate(
    `document.querySelector('.cloud-sync-result').textContent.replace(/\\s+/g, ' ').trim()`,
  )

  await setCloudInputs('http://127.0.0.1:1', 'TEST01')
  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-error')`,
    '网络失败提示',
  )
  const networkErrorText = await evaluate(
    `document.querySelector('.cloud-sync-error').textContent.replace(/\\s+/g, ' ').trim()`,
  )
  const afterNetworkFailure = await dbState()

  const rollbackQuestion = {
    ...firstCloudQuestion,
    stem: '这次写入应被完整回滚：$x=404$',
  }
  const rollbackAdded = {
    ...addedQuestion,
    stem: '这次新增也应被完整回滚：$x=405$',
  }
  cloud.setState({
    seq: 5,
    changes: [
      { seq: 4, qid: targetId, action: 'update', payload: rollbackQuestion },
      { seq: 5, qid: addedId, action: 'update', payload: rollbackAdded },
    ],
  })
  await setCloudInputs(cloud.url, 'TEST01')
  await evaluate(`(() => {
    window.__originalQuestionPut = IDBObjectStore.prototype.put
    window.__questionPutCalls = 0
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'questions') {
        window.__questionPutCalls += 1
        if (window.__questionPutCalls === 2) {
          throw new DOMException('forced rollback test', 'DataCloneError')
        }
      }
      return window.__originalQuestionPut.apply(this, args)
    }
  })()`)
  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-error')?.textContent.includes('已回滚')`,
    '写库回滚提示',
  )
  const rollbackErrorText = await evaluate(
    `document.querySelector('.cloud-sync-error').textContent.replace(/\\s+/g, ' ').trim()`,
  )
  const afterRollback = await dbState()
  await evaluate(`(() => {
    IDBObjectStore.prototype.put = window.__originalQuestionPut
    delete window.__originalQuestionPut
  })()`)

  await clickSync()
  await waitFor(
    evaluate,
    `document.querySelector('.cloud-sync-result')?.textContent.includes('同步完成')`,
    '回滚后的成功重试',
  )
  const recoveryText = await evaluate(
    `document.querySelector('.cloud-sync-result').textContent.replace(/\\s+/g, ' ').trim()`,
  )
  const afterRecovery = await dbState()
  const persistedConfig = await evaluate(
    `JSON.parse(localStorage.getItem('gaoshu-cloud-sync') || '{}')`,
  )

  await evaluate(`location.hash = '/'`)
  await waitFor(
    evaluate,
    `document.querySelector('.hero-primary-action') && document.querySelector('.hero h1')?.textContent.includes('342')`,
    '返回题库',
  )
  await evaluate(`document.querySelector('.hero-primary-action').click()`)
  await waitFor(
    evaluate,
    `location.hash.startsWith('#/practice-list') && document.querySelectorAll('.practice-list-item').length > 0`,
    '练习单生成',
  )

  const screenChecks = await evaluate(`(() => ({
    title: document.querySelector('.practice-list-hero h1')?.textContent.trim(),
    itemCount: document.querySelectorAll('.practice-list-item').length,
    exportButton: Array.from(document.querySelectorAll('button')).some((button) => button.textContent.trim() === '导出 PDF'),
    printHeaderText: document.querySelector('.print-sheet-header')?.textContent.replace(/\\s+/g, ' ').trim(),
    formulaCount: document.querySelectorAll('.practice-stem .katex').length,
  }))()`)
  const exportInvocation = await evaluate(`(() => {
    const button = Array.from(document.querySelectorAll('button')).find(
      (item) => item.textContent.trim() === '导出 PDF',
    )
    const originalPrint = window.print
    let calls = 0
    window.print = () => { calls += 1 }
    button.click()
    window.print = originalPrint
    return { clicked: Boolean(button), printCalls: calls }
  })()`)
  const listShot = await send('Page.captureScreenshot', { format: 'png' })
  writeFileSync(
    join(artifactDir, 'practice-list-screen.png'),
    Buffer.from(listShot.data, 'base64'),
  )

  await send('Emulation.setEmulatedMedia', { media: 'print' })
  const printChecks = await evaluate(`(() => {
    const style = (selector) => getComputedStyle(document.querySelector(selector))
    const firstFormula = document.querySelector('.practice-stem .katex')
    const answerBlocks = Array.from(document.querySelectorAll('.print-answer-block'))
    return {
      siteNav: style('.site-nav').display,
      practiceNav: style('.practice-nav').display,
      actions: style('.practice-list-actions').display,
      hero: style('.practice-list-hero').display,
      printHeader: style('.print-sheet-header').display,
      firstAnswerBlock: style('.print-answer-block').display,
      answerBlockHeight: answerBlocks[0]?.getBoundingClientRect().height || 0,
      formulaColor: firstFormula ? getComputedStyle(firstFormula).color : null,
      formulaFontSize: firstFormula ? getComputedStyle(firstFormula).fontSize : null,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
    }
  })()`)

  const pdf = await send('Page.printToPDF', {
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
  })
  writeFileSync(pdfPath, Buffer.from(pdf.data, 'base64'))
  await send('Emulation.setEmulatedMedia', { media: 'screen' })

  const report = {
    buildSeparate: 'npm run build passed before this browser run',
    settingsElements,
    sync: {
      cloudRequests: cloud.requests,
      zeroSeqLatestText,
      firstResultText,
      afterFirstSync,
      latestText,
      networkErrorText,
      afterNetworkFailure,
      rollbackErrorText,
      afterRollback,
      recoveryText,
      afterRecovery,
      persistedConfig,
      forcedPutCalls: await evaluate('window.__questionPutCalls'),
    },
    practice: { ...screenChecks, exportInvocation },
    printChecks,
    pdfPath,
  }
  writeFileSync(
    join(artifactDir, 'report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  cdp?.socket.close()
  stopProcess(chrome)
  stopProcess(preview)
  await cloud.close()
  const resolvedProfile = resolve(profileDir)
  if (
    resolvedProfile.startsWith(resolve(tmpdir())) &&
    resolvedProfile.includes('gaoshu-sixth-batch-')
  ) {
    rmSync(resolvedProfile, { recursive: true, force: true })
  }
}
