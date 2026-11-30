import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { chromium } from 'file:///C:/Users/mysk2008/AppData/Local/npm-cache/_npx/e41f203b7505f1fb/node_modules/playwright/index.mjs'

const root = 'D:/_scratch/gaoshu-mobile'
const base = 'http://127.0.0.1:4173'
const envPath = 'C:/Users/mysk2008/AppData/Local/hermes/.env'
const envText = fs.readFileSync(envPath, 'utf8')
const apiKey = envText
  .split(/\r?\n/)
  .find((line) => line.trim().startsWith('DEEPSEEK_API_KEY='))
  ?.slice('DEEPSEEK_API_KEY='.length)
  .trim()

assert.ok(apiKey, 'DEEPSEEK_API_KEY is missing')

const seed = JSON.parse(
  fs.readFileSync(path.join(root, 'public/seed-questions.json'), 'utf8'),
)
const letterOf = (answer) => {
  const match = /^\\?\$?[（(\[]?\s*([A-Da-d])\s*[）)\]$]?[.．、,，:：。]?\$?$/.exec(
    String(answer || '').trim(),
  )
  return match?.[1]?.toUpperCase() || ''
}
const singles = seed.filter(
  (item) =>
    item.type === 'single' &&
    item.kp &&
    Array.isArray(item.options) &&
    item.options.length >= 2 &&
    /^[A-D]$/.test(letterOf(item.answer)),
)
assert.ok(singles.length >= 2, 'need at least two single-choice questions')
const correctQuestion = singles[0]
const wrongQuestion = singles[1]
const calcQuestion = seed.find(
  (item) => item.type === 'calc' && item.kp && item.answer,
)
assert.ok(calcQuestion, 'need a calc question')

const correctIndex = 'ABCD'.indexOf(letterOf(correctQuestion.answer))
const wrongAnswerIndex = 'ABCD'.indexOf(letterOf(wrongQuestion.answer))
const wrongIndex = wrongAnswerIndex === 0 ? 1 : 0

const browser = await chromium.launch({
  headless: true,
  executablePath:
    'C:/Users/mysk2008/AppData/Local/ms-playwright/chromium-1208/chrome-win64/chrome.exe',
})
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  serviceWorkers: 'block',
})
await context.addInitScript(
  ({ key }) => {
    localStorage.setItem(
      'gs_llm',
      JSON.stringify({
        key,
        base: 'https://api.deepseek.com',
        model: 'deepseek-chat',
      }),
    )
    localStorage.setItem('gs_disclaimer_ok', new Date().toISOString())
  },
  { key: apiKey },
)
const page = await context.newPage()
page.setDefaultTimeout(30_000)

async function readAttempts() {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const open = indexedDB.open('gaoshu')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const request = db
            .transaction('attempts', 'readonly')
            .objectStore('attempts')
            .getAll()
          request.onerror = () => reject(request.error)
          request.onsuccess = () => resolve(request.result)
        }
      }),
  )
}

async function setPractice(ids, index = 0) {
  await page.evaluate(
    ({ questionIds, currentIndex }) => {
      localStorage.setItem(
        'gs_practice',
        JSON.stringify({
          ids: questionIds,
          index: currentIndex,
          source: '验收练习单',
          why: {},
          notices: [],
        }),
      )
    },
    { questionIds: ids, currentIndex: index },
  )
}

try {
  await page.goto(`${base}/login`, { waitUntil: 'networkidle' })
  await page.getByRole('button', { name: '注册', exact: true }).click()
  const nickname = `验收${Date.now()}`
  await page.locator('#n').fill(nickname)
  await page.locator('#p').fill('qa123456')
  await page.getByRole('button', { name: '注册并开始', exact: true }).click()
  await page.waitForURL(/\/home/, { timeout: 30_000 })
  const user = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('gs_user')),
  )
  assert.ok(user?.user_id, 'registration did not persist the user')

  await page.goto(`${base}/practice/start`, { waitUntil: 'networkidle' })
  const chatRequests = []
  page.on('request', (request) => {
    if (!request.url().includes('https://api.deepseek.com/chat/completions')) return
    chatRequests.push(request.postDataJSON())
  })
  const aiResponsePromise = page.waitForResponse(
    (response) =>
      response.url().includes('https://api.deepseek.com/chat/completions'),
    { timeout: 120_000 },
  )
  await page.getByRole('button', { name: /^开始 8 道$/ }).click()
  const aiResponse = await aiResponsePromise
  assert.equal(aiResponse.status(), 200, 'DeepSeek request did not return 200')
  const aiPayload = await aiResponse.json()
  await page.waitForURL(/\/practice\/GS/, { timeout: 30_000 })
  assert.equal(chatRequests.length, 1, 'expected exactly one pick request')

  const requestBody = chatRequests[0]
  const systemPrompt = requestBody.messages.find(
    (message) => message.role === 'system',
  )?.content
  const userPrompt = requestBody.messages.find(
    (message) => message.role === 'user',
  )?.content
  assert.ok(systemPrompt && userPrompt, 'pick request is missing prompts')

  const aiText = aiPayload.choices?.[0]?.message?.content
  const pickedRaw = JSON.parse(aiText).picked
  const candidateJson = userPrompt.match(
    /候选题目（只能从这里挑）：\n([^\n]+)/,
  )?.[1]
  assert.ok(candidateJson, 'user prompt is missing the candidate list')
  const candidates = JSON.parse(candidateJson)
  const allowedIds = new Set(candidates.map((item) => item.id))
  const outOfRange = pickedRaw.filter((item) => !allowedIds.has(item.id))
  assert.equal(outOfRange.length, 0, 'AI returned out-of-range ids')
  assert.ok(
    candidates.every(
      (item) =>
        Object.keys(item).sort().join(',') === 'id,kp,p_correct,tag',
    ),
    'candidate rows must only contain id/kp/p_correct/tag',
  )
  assert.ok(
    pickedRaw.every((item) => Array.from(String(item.why || '')).length <= 20),
    'an AI reason exceeds 20 characters',
  )
  await page.getByText('AI 推荐理由').waitFor()

  const ids = [correctQuestion.id, wrongQuestion.id, calcQuestion.id]

  await setPractice(ids, 0)
  await page.goto(`${base}/practice/${correctQuestion.id}`, {
    waitUntil: 'networkidle',
  })
  const beforeCorrect = await readAttempts()
  await page.locator('.options .option').nth(correctIndex).click()
  await page.getByText('已记录：做对了', { exact: false }).waitFor()
  assert.equal(
    await page.getByRole('button', { name: '做对了', exact: true }).count(),
    0,
    'manual right button is still visible for a single-choice question',
  )
  assert.equal(
    await page.getByRole('button', { name: '做错了', exact: true }).count(),
    0,
    'manual wrong button is still visible for a single-choice question',
  )
  const afterCorrect = await readAttempts()
  assert.equal(afterCorrect.length, beforeCorrect.length + 1)
  const correctAttempt = [...afterCorrect].sort((a, b) => b.id - a.id)[0]
  assert.equal(correctAttempt.questionId, correctQuestion.id)
  assert.equal(correctAttempt.result, 'right')

  await setPractice(ids, 1)
  await page.goto(`${base}/practice/${wrongQuestion.id}`, {
    waitUntil: 'networkidle',
  })
  const beforeWrong = await readAttempts()
  await page.locator('.options .option').nth(wrongIndex).click()
  await page
    .getByText('已判定：做错了，请选择错因后记录。', { exact: true })
    .waitFor()
  assert.equal(
    await page.getByRole('button', { name: '做对了', exact: true }).count(),
    0,
  )
  assert.equal(
    await page.getByRole('button', { name: '做错了', exact: true }).count(),
    0,
  )
  assert.equal((await readAttempts()).length, beforeWrong.length)
  await page.getByRole('button', { name: '算错', exact: true }).click()
  await page.getByText('已记录：做错了 · 算错', { exact: true }).waitFor()
  const afterWrong = await readAttempts()
  assert.equal(afterWrong.length, beforeWrong.length + 1)
  const wrongAttempt = [...afterWrong].sort((a, b) => b.id - a.id)[0]
  assert.equal(wrongAttempt.questionId, wrongQuestion.id)
  assert.equal(wrongAttempt.result, 'wrong')
  assert.equal(wrongAttempt.errorType, '算错')

  await setPractice(ids, 2)
  await page.goto(`${base}/practice/${calcQuestion.id}`, {
    waitUntil: 'networkidle',
  })
  assert.equal(
    await page.getByRole('button', { name: '做对了', exact: true }).count(),
    0,
    'manual verdict appeared before revealing a calc answer',
  )
  await page.getByRole('button', { name: '对答案', exact: true }).click()
  assert.equal(
    await page.getByRole('button', { name: '做对了', exact: true }).count(),
    1,
    'calc flow lost its manual right button',
  )
  assert.equal(
    await page.getByRole('button', { name: '做错了', exact: true }).count(),
    1,
    'calc flow lost its manual wrong button',
  )
  await page.getByRole('button', { name: '做对了', exact: true }).click()
  await page.getByText('已记录：做对了', { exact: false }).waitFor()
  const finalAttempts = await readAttempts()
  assert.equal(finalAttempts.length, 3)
  const calcAttempt = [...finalAttempts].sort((a, b) => b.id - a.id)[0]
  assert.equal(calcAttempt.questionId, calcQuestion.id)
  assert.equal(calcAttempt.result, 'right')

  await page.goto(`${base}/me`, { waitUntil: 'networkidle' })
  await page.locator('.stat-row .stat-value.num').first().waitFor()
  assert.equal(
    (await page.locator('.stat-row .stat-value.num').first().innerText()).trim(),
    '3',
  )
  const levelRows = await page.locator('.profile-level-row').evaluateAll((rows) =>
    rows.map((row) => ({
      level: row.getAttribute('data-level'),
      correctRate: row.getAttribute('data-correct-rate'),
      label: row.querySelector('.profile-level-track')?.getAttribute('aria-label'),
    })),
  )

  console.log('=== PICK SYSTEM PROMPT ===')
  console.log(systemPrompt)
  console.log('=== PICK USER PROMPT ===')
  console.log(userPrompt)
  console.log('=== FIRST 3 AI PICKS ===')
  console.log(JSON.stringify(pickedRaw.slice(0, 3), null, 2))
  console.log('=== ASSERTIONS ===')
  console.log(JSON.stringify({
    candidateCount: candidates.length,
    rawPickedCount: pickedRaw.length,
    outOfRangeIdCount: outOfRange.length,
    correctAttempt,
    wrongAttempt,
    calcAttempt,
    profileAttemptCount: finalAttempts.length,
    levelRows,
  }, null, 2))
} finally {
  await browser.close()
}
