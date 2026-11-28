import { readFileSync } from 'node:fs'
import { splitFormulaText, renderFormulaHtml } from '../src/lib/formula.js'

const questions = JSON.parse(
  readFileSync(new URL('../public/seed-questions.json', import.meta.url), 'utf8'),
)

const failures = []
let formulaCount = 0

function audit(questionId, field, text) {
  for (const part of splitFormulaText(text)) {
    if (part.type !== 'formula') continue
    formulaCount += 1
    if (!renderFormulaHtml(part.tex, part.display)) {
      failures.push({ questionId, field, source: part.value })
    }
  }
}

for (const question of questions) {
  audit(question.id, 'stem', question.stem)
  audit(question.id, 'answer', question.answer)
  const steps = Array.isArray(question.solution) ? question.solution : []
  steps.forEach((step, index) => audit(question.id, `solution[${index}]`, step))
}

const delimiterSample = String.raw`行内 $x^2$，圆括号 \(y^2\)，独立 \[z^3\]，块 $$a+b$$`
const delimiterParts = splitFormulaText(delimiterSample).filter(
  (part) => part.type === 'formula',
)
const delimiterChecks = {
  formulaCount: delimiterParts.length,
  inlineDollar: delimiterParts.some(
    (part) => part.value === '$x^2$' && !part.display,
  ),
  inlineParentheses: delimiterParts.some(
    (part) => part.value === '\\(y^2\\)' && !part.display,
  ),
  displayBrackets: delimiterParts.some(
    (part) => part.value === '\\[z^3\\]' && part.display,
  ),
  displayDollars: delimiterParts.some(
    (part) => part.value === '$$a+b$$' && part.display,
  ),
  allRendered: delimiterParts.every((part) =>
    Boolean(renderFormulaHtml(part.tex, part.display)),
  ),
  invalidFallsBack: renderFormulaHtml('\\notacommand', false) === null,
}

console.log(
  JSON.stringify(
    { questions: questions.length, formulaCount, failures, delimiterChecks },
    null,
    2,
  ),
)
