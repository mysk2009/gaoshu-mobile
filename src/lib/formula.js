import katex from 'katex'

function isEscaped(text, index) {
  let backslashes = 0

  for (let cursor = index - 1; cursor >= 0 && text[cursor] === '\\'; cursor -= 1) {
    backslashes += 1
  }

  return backslashes % 2 === 1
}

function findClosing(text, delimiter, start) {
  for (let index = start; index < text.length; index += 1) {
    if (!text.startsWith(delimiter, index) || isEscaped(text, index)) continue

    if (delimiter === '$' && text[index + 1] === '$') {
      index += 1
      continue
    }

    return index
  }

  return -1
}

export function splitFormulaText(source) {
  const text = String(source ?? '')
  const parts = []
  let textStart = 0
  let index = 0

  function pushText(value) {
    if (!value) return
    const previous = parts[parts.length - 1]

    if (previous?.type === 'text') {
      previous.value += value
    } else {
      parts.push({ type: 'text', value })
    }
  }

  while (index < text.length) {
    let delimiter
    let display = false

    if (text.startsWith('$$', index) && !isEscaped(text, index)) {
      delimiter = '$$'
      display = true
    } else if (text.startsWith('\\[', index) && !isEscaped(text, index)) {
      delimiter = '\\['
      display = true
    } else if (text.startsWith('\\(', index) && !isEscaped(text, index)) {
      delimiter = '\\('
    } else if (text[index] === '$' && !isEscaped(text, index)) {
      delimiter = '$'
    } else {
      index += 1
      continue
    }

    const closingDelimiter =
      delimiter === '\\[' ? '\\]' : delimiter === '\\(' ? '\\)' : delimiter
    const closing = findClosing(text, closingDelimiter, index + delimiter.length)

    if (closing === -1) {
      index += delimiter.length
      continue
    }

    pushText(text.slice(textStart, index))

    const end = closing + closingDelimiter.length
    parts.push({
      type: 'formula',
      display,
      value: text.slice(index, end),
      tex: text.slice(index + delimiter.length, closing),
    })

    index = end
    textStart = end
  }

  pushText(text.slice(textStart))
  return parts
}

function sanitizeLatex(tex) {
  const cleaned = String(tex ?? '')
    .replace(/\\mbox(?![A-Za-z])/g, '\\text')
    .replace(/\\(?:tag\*?|label)\s*\{[^{}]*\}/g, '')

  return repairDoubleSuperscript(repairEvaluationBars(cleaned))
}

function readBracedGroup(input, start) {
  let index = start
  while (index < input.length && /\s/u.test(input[index])) index += 1
  if (input[index] !== '{') return null

  let depth = 1
  const bodyStart = index + 1
  index += 1

  while (index < input.length && depth > 0) {
    if (input[index] === '\\') {
      index += 2
      continue
    }
    if (input[index] === '{') depth += 1
    if (input[index] === '}') depth -= 1
    index += 1
  }

  if (depth > 0) return null
  return { body: input.slice(bodyStart, index - 1), end: index }
}

function repairDoubleSuperscript(tex) {
  let output = ''
  let cursor = 0
  let index = 0

  while (index < tex.length) {
    if (!/[A-Za-z0-9]/u.test(tex[index])) {
      index += 1
      continue
    }

    const baseEnd = index + 1
    let position = baseEnd
    while (position < tex.length && /\s/u.test(tex[position])) position += 1
    if (tex[position] !== '^') {
      index = baseEnd
      continue
    }

    const superscript = readBracedGroup(tex, position + 1)
    if (!superscript) {
      index = baseEnd
      continue
    }

    position = superscript.end
    while (position < tex.length && /\s/u.test(tex[position])) position += 1
    if (tex[position] !== '_') {
      index = baseEnd
      continue
    }

    const subscript = readBracedGroup(tex, position + 1)
    if (!subscript) {
      index = baseEnd
      continue
    }

    position = subscript.end
    while (position < tex.length && /\s/u.test(tex[position])) position += 1
    if (tex[position] !== '^') {
      index = baseEnd
      continue
    }

    const upperBound = readBracedGroup(tex, position + 1)
    if (!upperBound) {
      index = baseEnd
      continue
    }

    output += tex.slice(cursor, baseEnd)
    output += `^{${superscript.body}}\\left.\\right|_{${subscript.body}}^{${upperBound.body}}`
    cursor = upperBound.end
    index = upperBound.end
  }

  return output + tex.slice(cursor)
}

function repairEvaluationBars(tex) {
  const command = /\\(Bigg|Big|bigg|big)(?![A-Za-z])\s*_/g
  let output = ''
  let cursor = 0
  let match

  while ((match = command.exec(tex)) !== null) {
    const lower = readBracedGroup(tex, match.index + match[0].length)
    if (!lower) continue

    let position = lower.end
    while (position < tex.length && /\s/u.test(tex[position])) position += 1
    if (tex[position] !== '^') continue

    const upper = readBracedGroup(tex, position + 1)
    if (!upper) continue

    output += tex.slice(cursor, match.index)
    output += `\\${match[1]}|_{${lower.body}}^{${upper.body}}`
    cursor = upper.end
    command.lastIndex = upper.end
  }

  return output + tex.slice(cursor)
}

export function renderFormulaHtml(tex, display) {
  if (!String(tex).trim()) return null

  try {
    return katex.renderToString(sanitizeLatex(tex), {
      displayMode: display,
      throwOnError: true,
      strict: 'ignore',
      output: 'html',
      trust: false,
    })
  } catch {
    return null
  }
}
