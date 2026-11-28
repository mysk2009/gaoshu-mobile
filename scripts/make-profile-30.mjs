import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const questions = JSON.parse(
  readFileSync(resolve(projectRoot, 'public', 'seed-questions.json'), 'utf8'),
)
const chapterNumbers = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
}

function chapterOrder(chapter) {
  const match = /^第([一二三四五六七\d]+)章/.exec(chapter || '')
  return Number(match?.[1]) || chapterNumbers[match?.[1]] || 999
}

const chapterMap = new Map()
for (const question of questions) {
  if (!chapterMap.has(question.chapter)) chapterMap.set(question.chapter, [])
  chapterMap.get(question.chapter).push(question)
}
const chapterGroups = [...chapterMap.entries()].sort(
  ([left], [right]) => chapterOrder(left) - chapterOrder(right),
)

const selected = []
for (let index = 0; selected.length < 30; index += 1) {
  for (const [, items] of chapterGroups) {
    if (items[index] && selected.length < 30) selected.push(items[index])
  }
}

const wrongIndexes = new Set([2, 5, 8, 10, 14, 18, 22, 25, 27, 29])
const errorTypes = ['不会', '算错', '看错题', '没时间']
let wrongNumber = 0
const startedAt = Date.parse('2026-11-27T08:00:00.000Z')

const fixture = {
  now: '2026-11-28T12:00:00+08:00',
  attempts: selected.map((question, index) => {
    const wrong = wrongIndexes.has(index)
    return {
      id: index + 1,
      question_id: question.id,
      chapter: question.chapter,
      kp: question.kp,
      result: wrong ? 'wrong' : 'right',
      error_type: wrong ? errorTypes[wrongNumber++ % errorTypes.length] : 'none',
      viewed_solution: [0, 12, 20].includes(index),
      seconds: 40 + index * 7,
      created_at: new Date(startedAt - index * 21 * 60 * 60 * 1000).toISOString(),
    }
  }),
}

const output = resolve(
  projectRoot,
  process.argv[2] || '.qa/profile-30-fixture.json',
)
mkdirSync(dirname(output), { recursive: true })
writeFileSync(output, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8')
console.log(JSON.stringify({ output, count: fixture.attempts.length }))
