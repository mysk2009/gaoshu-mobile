import { useMemo } from 'react'
import { renderFormulaHtml, splitFormulaText } from '../lib/formula'

function FormulaPart({ part }) {
  if (part.type === 'text') {
    return <span className="formula-text">{part.value}</span>
  }

  const html = renderFormulaHtml(part.tex, part.display)

  if (!html) {
    return <span className="formula-fallback">{part.value}</span>
  }

  return (
    <span
      className={part.display ? 'formula-display' : 'formula-inline'}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

export default function Formula({ text, className = '' }) {
  const parts = useMemo(() => splitFormulaText(text), [text])

  return (
    <span className={`formula-host ${className}`.trim()}>
      {parts.map((part, index) => (
        <FormulaPart key={index} part={part} />
      ))}
    </span>
  )
}
