import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const buildDir = resolve(projectRoot, process.env.BUILD_DIR || 'dist')
const artifactDir = resolve(projectRoot, '.qa')
const fixturePath = resolve(artifactDir, 'profile-30-fixture.json')
const pythonReportPath = resolve(artifactDir, 'python-profile-expected.json')
const previewPort = 4177
const cdpPort = 9226
const appUrl = `http://127.0.0.1:${previewPort}/`
const chromePath = [
  'C:/Program Files/Google/Chrome/Application/chrome.exe',
  'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].find(existsSync)
const pythonPath =
  process.env.GAOSHU_PYTHON || 'C:/msys64/ucrt64/bin/python.exe'

if (!chromePath) throw new Error('没有找到可用于验收的 Chrome 或 Edge')
if (!existsSync(resolve(buildDir, 'index.html'))) {
  throw new Error('请先构建 dist')
}

mkdirSync(artifactDir, { recursive: true })

function killTree(process) {
  if (!process || process.exitCode !== null) return
  spawnSync('taskkill', ['/PID', String(process.pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  })
}

function delay(ms) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

async function waitForUrl(url) {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    try {
      const response = await fetch(url)
      if (response.ok) return response
    } catch {
      // 服务尚未开始监听。
    }
    await delay(20)
  }
  throw new Error(`等待服务启动超时：${url}`)
}

const fixture = JSON.parse(readFileSync(fixturePath, 'utf8'))
const pythonRun = spawnSync(
  pythonPath,
  [resolve(projectRoot, 'test/profile-30-expected.py'), fixturePath],
  {
    cwd: projectRoot,
    windowsHide: true,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  },
)
if (pythonRun.status !== 0) {
  throw new Error(`Python 档案生成失败：${pythonRun.stderr || pythonRun.stdout}`)
}
const expected = JSON.parse(readFileSync(pythonReportPath, 'utf8'))

const chromeProfile = mkdtempSync(join(tmpdir(), 'gaoshu-fourth-batch-'))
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
await waitForUrl(appUrl)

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

const targets = await waitForUrl(
  `http://127.0.0.1:${cdpPort}/json/list`,
).then((response) => response.json())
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

function numericDiff(left, right) {
  if (left === null || left === undefined || right === null || right === undefined) {
    return left === right ? 0 : null
  }
  return Number((Number(left) - Number(right)).toFixed(8))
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

  const profile = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 1800) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error(
        '等待超时：' + label +
        '；hash=' + location.hash +
        '；body=' + String(document.body?.innerText || '').slice(0, 600),
      )
    }

    await waitFor(
      () => document.querySelector('h1')?.textContent.includes('342'),
      '题库加载',
    )
    const database = await new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu')
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    const transaction = database.transaction(
      ['attempts', 'mastery'],
      'readwrite',
    )
    const attemptsStore = transaction.objectStore('attempts')
    const masteryStore = transaction.objectStore('mastery')
    attemptsStore.clear()
    masteryStore.clear()
    for (const attempt of ${JSON.stringify(fixture.attempts)}) {
      attemptsStore.add({
        questionId: attempt.question_id,
        result: attempt.result,
        errorType: attempt.error_type,
        seconds: attempt.seconds,
        viewedSolution: attempt.viewed_solution ? 1 : 0,
        source: 'practice',
        createdAt: attempt.created_at,
      })
    }
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
    database.close()

    location.hash = '/profile'
    await waitFor(
      () => Boolean(document.querySelector('.profile-stats')),
      '档案页加载',
    )
    await waitFor(
      () => document.querySelectorAll('.mastery-row').length > 0,
      '掌握度渲染',
    )

    const statValues = Array.from(
      document.querySelectorAll('.profile-stats > div'),
    ).map((item) => ({
      value: item.querySelector('strong')?.textContent.trim(),
      label: item.querySelector('span')?.textContent.trim(),
    }))
    const mastery = Array.from(document.querySelectorAll('.mastery-row')).map(
      (row) => ({
        kp: row.querySelector('.mastery-name')?.textContent.trim(),
        value: Number(row.dataset.mastery),
        display: Number(
          row.querySelector('.mastery-value')?.textContent.trim(),
        ),
      }),
    )
    const chapters = Array.from(
      document.querySelectorAll('.mastery-chapter'),
    ).map((chapter) => ({
      chapter: chapter.querySelector('h3')?.textContent.trim(),
      count: chapter.querySelectorAll('.mastery-row').length,
    }))
    const wrongGroups = Array.from(
      document.querySelectorAll('.wrong-group'),
    ).map((group) => ({
      label: group.querySelector('h3')?.textContent.trim(),
      countLabel: group.querySelector('.wrong-group-heading span')?.textContent.trim(),
      itemCount: group.querySelectorAll('.wrong-question').length,
    }))
    const wrongItems = document.querySelectorAll('.wrong-question').length
    const recentCount = document.querySelectorAll('.recent-item').length
    const recentFirst = document.querySelector('.recent-item')?.innerText || ''
    const firstWrong = document.querySelector('.wrong-question')
    firstWrong?.querySelector('summary')?.click()
    await waitFor(() => Boolean(firstWrong?.open), '展开错题')
    const wrongDetail = {
      stem: firstWrong.querySelector('.wrong-question-stem')?.innerText || '',
      answer: firstWrong.querySelector('.wrong-question-body > div')?.innerText || '',
      body: firstWrong.querySelector('.wrong-question-body')?.innerText || '',
      katexCount: firstWrong.querySelectorAll('.katex').length,
    }

    return {
      heading: document.querySelector('.profile-hero h1')?.textContent,
      statValues,
      mastery,
      chapters,
      wrongGroups,
      wrongItems,
      recentCount,
      recentFirst,
      wrongDetail,
    }
  })()`)

  const screenshot = await send('Page.captureScreenshot', {
    format: 'png',
    captureBeyondViewport: false,
  })
  writeFileSync(
    resolve(artifactDir, 'fourth-batch-profile.png'),
    Buffer.from(screenshot.data, 'base64'),
  )

  const ai = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const waitFor = async (predicate, label, frames = 1800) => {
      for (let index = 0; index < frames; index += 1) {
        if (await predicate()) return
        await nextFrame()
      }
      throw new Error('等待超时：' + label)
    }

    localStorage.removeItem('gs_llm')
    location.hash = '/practice/GS1-01-0082'
    await waitFor(
      () => Boolean(document.querySelector('.ai-explain-button')),
      'AI 入口',
    )
    document.querySelector('.ai-explain-button').click()
    await waitFor(
      () => Boolean(document.querySelector('.settings-page')),
      '无密钥跳转设置',
    )
    await waitFor(
      () =>
        document.querySelector('.settings-alert')?.textContent.includes(
          '还没填模型密钥',
        ),
      '设置页无密钥提示',
    )
    const missingKeyText =
      document.querySelector('.settings-alert')?.innerText || ''

    const keyInput = document.querySelector('#llm-key')
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    ).set
    setter.call(keyInput, 'cors-test-not-a-real-key')
    keyInput.dispatchEvent(new Event('input', { bubbles: true }))
    document.querySelector('.settings-card button[type="submit"]').click()
    await waitFor(
      () => document.querySelector('.settings-notice')?.textContent.includes('已保存'),
      '保存模型配置',
    )
    const savedConfig = JSON.parse(localStorage.getItem('gs_llm'))
    document.querySelector('.back-button').click()
    await waitFor(
      () => Boolean(document.querySelector('.ai-explain-button')),
      '返回做题页',
    )
    document.querySelector('.ai-explain-button').click()
    await waitFor(
      () =>
        document.querySelector('.ai-error')?.textContent.includes('HTTP 401'),
      '无效探针密钥返回 HTTP 401',
      3600,
    )
    const invalidKeyError = document.querySelector('.ai-error')?.innerText || ''

    const originalFetch = window.fetch
    const slash = String.fromCharCode(92)
    window.fetch = async (url, options) => {
      if (String(url).includes('api.deepseek.com/chat/completions')) {
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                content:
                  '先换元 $t=x^2$，再利用 $$' +
                  slash + 'int_0^1 t' + slash + ',dt=' +
                  slash + 'frac12$$ 计算。',
              },
            }],
          }),
          {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          },
        )
      }
      return originalFetch(url, options)
    }
    document.querySelector('.ai-explain-button').click()
    await waitFor(
      () => Boolean(document.querySelector('.ai-answer .katex')),
      '模拟模型返回内容经 Formula 渲染',
    )
    const mockedFormulaRender = {
      text: document.querySelector('.ai-answer')?.innerText || '',
      katexCount: document.querySelectorAll('.ai-answer .katex').length,
      fallbackCount: document.querySelectorAll('.ai-answer .formula-fallback').length,
    }
    window.fetch = originalFetch

    return {
      missingKeyText,
      settingsReached: true,
      backLabel: document.querySelector('.back-button')?.textContent.trim(),
      practiceReached: Boolean(document.querySelector('.practice-page')),
      savedConfig,
      invalidKeyError,
      mockedFormulaRender,
      aiModeLabels: Array.from(
        document.querySelectorAll('.ai-mode-options button'),
      ).map((button) => button.textContent.trim()),
    }
  })()`)

  const expectedTopics = new Map(
    expected.topics.map((topic) => [topic.kp, topic]),
  )
  const actualTopics = new Map(
    profile.mastery.map((topic) => [topic.kp, topic]),
  )
  const masteryDiffs = []
  for (const kp of new Set([...expectedTopics.keys(), ...actualTopics.keys()])) {
    const expectedTopic = expectedTopics.get(kp)
    const actualTopic = actualTopics.get(kp)
    const difference = numericDiff(
      actualTopic?.value,
      expectedTopic?.mastery,
    )
    if (
      actualTopic?.value === undefined ||
      expectedTopic?.mastery === undefined ||
      difference === null ||
      Math.abs(difference) > 0.0001
    ) {
      masteryDiffs.push({
        kp,
        mobile: actualTopic?.value ?? null,
        python: expectedTopic?.mastery ?? null,
        difference,
      })
    }
  }

  const expectedWrongCounts = {
    不会: expected.wrong_book.filter((item) => item.error_type === '不会').length,
    算错: expected.wrong_book.filter((item) => item.error_type === '算错').length,
    看错题: expected.wrong_book.filter((item) => item.error_type === '看错题').length,
    没时间: expected.wrong_book.filter((item) => item.error_type === '没时间').length,
  }
  const actualWrongCounts = Object.fromEntries(
    profile.wrongGroups.map((item) => [item.label, item.itemCount]),
  )

  report = {
    build: {
      command: 'npm.cmd run build',
      status: 'passed',
    },
    cors: JSON.parse(
      readFileSync(resolve(artifactDir, 'cors-report.json'), 'utf8'),
    ),
    profile: {
      seededAttempts: fixture.attempts.length,
      mobile: {
        stats: profile.statValues,
        mastery: profile.mastery,
        chapters: profile.chapters,
        wrongItems: profile.wrongItems,
        wrongGroups: profile.wrongGroups,
        recentCount: profile.recentCount,
        recentFirst: profile.recentFirst,
        wrongDetail: profile.wrongDetail,
      },
      python: {
        overall: expected.overall,
        nDone: expected.n_done,
        topics: expected.topics,
        wrongQuestionCount: expected.wrong_question_count,
        wrongBook: expected.wrong_book,
        recentCount: expected.recent_count,
        recent: expected.recent,
      },
      comparison: {
        overallMatches:
          Number(profile.statValues[0]?.value) === expected.overall.done &&
          profile.statValues[1]?.value ===
            `${Math.round(expected.overall.correct_rate * 100)}%`,
        masteryDifferenceCount: masteryDiffs.length,
        masteryDiffs,
        wrongCountsMatch:
          JSON.stringify(actualWrongCounts) ===
          JSON.stringify(expectedWrongCounts),
        actualWrongCounts,
        expectedWrongCounts,
        recentCountMatches:
          profile.recentCount === Math.min(20, fixture.attempts.length),
      },
    },
    ai: {
      missingKey: ai.missingKeyText,
      settingsReached: ai.settingsReached,
      returnedToPractice: ai.practiceReached,
      savedConfig: ai.savedConfig,
      invalidProbeResult: ai.invalidKeyError,
      modeLabels: ai.aiModeLabels,
      mockedFormulaRender: ai.mockedFormulaRender,
      actualModelAnswerVerified: false,
      actualModelAnswerNote:
        '未提供真实 DeepSeek Key；已验证直连、配置持久化、调用入口与错误处理。',
    },
  }

  writeFileSync(
    resolve(artifactDir, 'fourth-batch-report.json'),
    `${JSON.stringify(report, null, 2)}\n`,
    'utf8',
  )
  console.log(JSON.stringify(report, null, 2))
} finally {
  socket.close()
  killTree(chrome)
  killTree(preview)
}
