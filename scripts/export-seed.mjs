import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const sourceRoot = resolve(projectRoot, '..', '..', 'gaoshu-recommender')
const databasePath = resolve(sourceRoot, 'data', 'questions.db')
const knowledgePath = resolve(sourceRoot, 'data', 'knowledge_points.json')
const outputPath = resolve(projectRoot, 'public', 'seed-questions.json')
const versionPath = resolve(projectRoot, 'public', 'seed-version.json')

if (!existsSync(databasePath)) {
  throw new Error(`找不到源题库：${databasePath}`)
}
if (!existsSync(knowledgePath)) {
  throw new Error(`找不到知识点映射：${knowledgePath}`)
}

function queryJsonFile(sql) {
  const temporaryPath = resolve(tmpdir(), `gaoshu-seed-${process.pid}.json`)
  const outputPathForSqlite = temporaryPath.replaceAll('\\', '/')

  try {
    execFileSync(
      'sqlite3',
      [
        '-readonly',
        '-json',
        databasePath,
        `.output "${outputPathForSqlite}"`,
        sql,
      ],
      { maxBuffer: 64 * 1024 * 1024 },
    )
    return JSON.parse(readFileSync(temporaryPath, 'utf8'))
  } finally {
    if (existsSync(temporaryPath)) unlinkSync(temporaryPath)
  }
}

function parseArray(value) {
  if (Array.isArray(value)) return value
  if (!value) return []

  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

const knowledgePoints = JSON.parse(readFileSync(knowledgePath, 'utf8'))
const rows = queryJsonFile(`
  SELECT
    id,
    stem,
    answer,
    solution,
    type,
    level,
    kp_main,
    source,
    kp_rel,
    COUNT(*) OVER () AS activeCount
  FROM questions
  WHERE deleted_at IS NULL
  ORDER BY id
`)
const activeCount = rows[0]?.activeCount ?? 0

const missingChapterMappings = new Set()
const questions = rows.map((row) => {
  const kp = String(row.kp_main || '').trim()
  const chapter = knowledgePoints[kp]?.chapter

  if (!chapter) missingChapterMappings.add(kp || '(空知识点)')

  return {
    id: String(row.id),
    stem: String(row.stem || ''),
    answer: String(row.answer || ''),
    solution: parseArray(row.solution),
    type: String(row.type || ''),
    level: Number(row.level),
    chapter: chapter || '未分类',
    kp,
    source: String(row.source || ''),
    tags: parseArray(row.kp_rel).map(String),
  }
})

if (questions.length !== Number(activeCount)) {
  throw new Error(
    `导出数量不一致：数据库未删除 ${activeCount} 道，实际导出 ${questions.length} 道`,
  )
}
if (missingChapterMappings.size > 0) {
  throw new Error(
    `以下知识点没有章节映射：${Array.from(missingChapterMappings).join('、')}`,
  )
}

mkdirSync(dirname(outputPath), { recursive: true })
const seedContent = JSON.stringify(questions)
writeFileSync(outputPath, seedContent, 'utf8')
writeFileSync(
  versionPath,
  `${JSON.stringify({
    version: new Date().toISOString().slice(0, 10),
    count: questions.length,
    sha256: createHash('sha256').update(seedContent).digest('hex'),
  }, null, 2)}\n`,
  'utf8',
)

const chapterCounts = Object.fromEntries(
  Array.from(
    questions.reduce((counts, question) => {
      counts.set(question.chapter, (counts.get(question.chapter) || 0) + 1)
      return counts
    }, new Map()),
  ).sort((a, b) => a[0].localeCompare(b[0], 'zh-CN', { numeric: true })),
)

console.log(`已导出 ${questions.length} 道未删除题到 ${outputPath}`)
console.log(JSON.stringify(chapterCounts, null, 2))
