import { execFileSync } from 'node:child_process'
import { matchesTextAnswer } from '../src/lib/grading.js'

const databasePath = 'D:/gaoshu-recommender/data/questions.db'
const sql = `
  SELECT id, type, answer FROM (
    SELECT id, type, answer FROM questions
    WHERE deleted_at IS NULL AND type = 'single'
    ORDER BY id LIMIT 4
  )
  UNION ALL
  SELECT id, type, answer FROM (
    SELECT id, type, answer FROM questions
    WHERE deleted_at IS NULL AND type = 'proof'
    ORDER BY id LIMIT 3
  )
  UNION ALL
  SELECT id, type, answer FROM (
    SELECT id, type, answer FROM questions
    WHERE deleted_at IS NULL AND type = 'calc'
    ORDER BY id LIMIT 3
  )
`
const rows = JSON.parse(
  execFileSync(
    'sqlite3',
    ['-readonly', '-json', databasePath, sql],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  ),
)

const results = rows.map((question) => {
  const wrongInput = `${question.answer}错误`

  return {
    id: question.id,
    type: question.type,
    standardInput: question.answer,
    standardVerdict: matchesTextAnswer(question, question.answer)
      ? 'right'
      : 'wrong',
    wrongInput,
    wrongVerdict: matchesTextAnswer(question, wrongInput) ? 'right' : 'wrong',
  }
})

console.log(JSON.stringify(results, null, 2))
