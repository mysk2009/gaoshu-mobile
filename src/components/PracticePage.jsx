import { useEffect, useRef, useState } from 'react'
import Formula from './Formula'
import AutoDismissStatus from './AutoDismissStatus'
import { addAttempt } from '../lib/localdb'
import { matchesTextAnswer } from '../lib/grading'
import { LOCAL_USER_ID, recalcMastery } from '../lib/recommend'
import {
  EXPLAIN_MODES,
  explainQuestion,
  readLlmConfig,
} from '../lib/llm'

const TYPE_LABELS = {
  calc: '计算题',
  proof: '证明题',
  single: '选择题',
}

const ERROR_TYPES = ['不会', '算错', '看错题', '没时间']

export default function PracticePage({
  question,
  onBack,
  backLabel = '返回题库',
  offerPlanReturn = false,
  onOpenSettings,
}) {
  const startedAt = useRef(Date.now())
  const writing = useRef(false)
  const aiRequest = useRef(null)
  const [input, setInput] = useState('')
  const [judgement, setJudgement] = useState(null)
  const [errorType, setErrorType] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [savedAttemptId, setSavedAttemptId] = useState(null)
  const [solutionOpen, setSolutionOpen] = useState(false)
  const [aiMode, setAiMode] = useState('idea')
  const [aiText, setAiText] = useState('')
  const [aiError, setAiError] = useState('')
  const [aiLoading, setAiLoading] = useState(false)

  useEffect(() => {
    startedAt.current = Date.now()
    return () => {
      aiRequest.current?.abort()
    }
  }, [question.id])

  const solutionSteps = Array.isArray(question.solution)
    ? question.solution
    : question.solution
      ? [question.solution]
      : []

  async function saveAttempt(result, reason, seconds = judgement?.seconds) {
    if (writing.current || savedAttemptId !== null || seconds === undefined) return

    writing.current = true
    setSaving(true)
    setSaveError('')

    try {
      const id = await addAttempt({
        questionId: question.id,
        result,
        errorType: reason,
        seconds,
        createdAt: new Date().toISOString(),
      })
      setSavedAttemptId(id)
      await recalcMastery(LOCAL_USER_ID)
    } catch (error) {
      setSaveError(error.message || '记录写入失败')
    } finally {
      writing.current = false
      setSaving(false)
    }
  }

  function checkAnswer() {
    if (judgement) return

    const correct = matchesTextAnswer(question, input)
    const result = correct ? 'right' : 'wrong'
    const seconds = Math.max(
      0,
      Math.round((Date.now() - startedAt.current) / 1000),
    )

    setJudgement({ result, seconds })

    if (correct) {
      setErrorType('none')
      window.requestAnimationFrame(() => saveAttempt('right', 'none', seconds))
    }
  }

  function chooseErrorType(reason) {
    if (errorType || savedAttemptId !== null) return
    setErrorType(reason)
    saveAttempt('wrong', reason)
  }

  async function askAi() {
    if (aiLoading) return
    const config = readLlmConfig()
    if (!config.key) {
      setAiError('还没填模型密钥')
      onOpenSettings?.('missing-key')
      return
    }

    aiRequest.current?.abort()
    const controller = new AbortController()
    aiRequest.current = controller
    setAiLoading(true)
    setAiError('')
    setAiText('')

    try {
      const explanation = await explainQuestion(
        question,
        aiMode,
        controller.signal,
      )
      if (!controller.signal.aborted) setAiText(explanation)
    } catch (error) {
      if (error.name !== 'AbortError') {
        setAiError(error.message || 'AI 讲解请求失败')
      }
    } finally {
      if (aiRequest.current === controller) {
        aiRequest.current = null
        setAiLoading(false)
      }
    }
  }

  return (
    <main
      className={`page practice-page${judgement ? '' : ' has-submit-dock'}`}
    >
      <nav className="practice-nav" aria-label="做题导航">
        <button type="button" className="back-button" onClick={onBack}>
          <span aria-hidden="true">←</span>
          {backLabel}
        </button>
        <span className="question-id">{question.id}</span>
      </nav>

      <section className="practice-card">
        <div className="practice-meta">
          <span className="level-badge">L{question.level}</span>
          <span className="meta-chip">
            {TYPE_LABELS[question.type] || question.type || '未分类'}
          </span>
          <span className="meta-chip">{question.chapter || '未分类'}</span>
          {question.kp && <span className="meta-chip">{question.kp}</span>}
        </div>

        <div className="stem-block">
          <Formula text={question.stem} />
        </div>

        <label className="answer-label" htmlFor="answer-input">
          你的答案或思路
        </label>
        <textarea
          id="answer-input"
          className="answer-input"
          value={input}
          onChange={(event) => setInput(event.target.value)}
          placeholder="可以写最终答案，也可以先记录思路…"
          rows={7}
          disabled={Boolean(judgement)}
        />

        {!judgement && (
          <div className="answer-submit-dock">
            <button
              type="button"
              className="primary-button"
              onClick={checkAnswer}
            >
              对答案
            </button>
          </div>
        )}

        {judgement && (
          <section
            className={`result-card ${judgement.result === 'right' ? 'is-right' : 'is-wrong'}`}
            aria-live="polite"
          >
            <div className="result-heading">
              <strong>
                {judgement.result === 'right' ? '回答正确' : '回答错误'}
              </strong>
              <span>用时 {judgement.seconds} 秒</span>
            </div>

            <div className="standard-answer">
              <span className="section-label">标准答案</span>
              <Formula text={question.answer} />
            </div>

            {judgement.result === 'wrong' && (
              <div className="error-reason">
                <span className="section-label">
                  {errorType ? '已选择错因' : '请选择一个错因'}
                </span>
                <div className="reason-options">
                  {ERROR_TYPES.map((reason) => (
                    <button
                      type="button"
                      key={reason}
                      className={errorType === reason ? 'is-selected' : ''}
                      disabled={Boolean(errorType) || saving}
                      onClick={() => chooseErrorType(reason)}
                    >
                      {reason}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(saving || saveError) && (
              <div className="save-status">
                {saving && '正在记录本次作答…'}
                {saveError && (
                  <>
                    记录失败：{saveError}
                    <button
                      type="button"
                      onClick={() =>
                        saveAttempt(judgement.result, errorType || 'none')
                      }
                    >
                      重试
                    </button>
                  </>
                )}
              </div>
            )}

            {savedAttemptId !== null && (
              <AutoDismissStatus className="practice-record-status">
                已记录本次作答（#{savedAttemptId}）
              </AutoDismissStatus>
            )}

            {offerPlanReturn && (
              <button
                type="button"
                className="plan-return-button"
                onClick={onBack}
                disabled={savedAttemptId === null}
              >
                {savedAttemptId === null
                  ? '记录后返回练习单'
                  : '完成本题，返回练习单'}
              </button>
            )}
          </section>
        )}

        <section className="solution-section">
          <button
            type="button"
            className="solution-toggle"
            aria-expanded={solutionOpen}
            onClick={() => setSolutionOpen((open) => !open)}
          >
            <span>{solutionOpen ? '收起解析' : '查看解析'}</span>
            <span aria-hidden="true">{solutionOpen ? '⌃' : '⌄'}</span>
          </button>

          {solutionOpen && (
            <div className="solution-body">
              {solutionSteps.length > 0 ? (
                solutionSteps.map((step, index) => (
                  <div className="solution-step" key={index}>
                    <span className="step-number">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div className="step-content">
                      <Formula text={step} />
                    </div>
                  </div>
                ))
              ) : (
                <p className="empty-solution">这道题暂未录入解析。</p>
              )}
            </div>
          )}
        </section>

        <section className="ai-section">
          <div className="ai-heading">
            <div>
              <span className="eyebrow">DEEPSEEK</span>
              <h2>让 AI 讲这道题</h2>
            </div>
            <button
              type="button"
              className="ai-settings-link"
              onClick={() => onOpenSettings?.()}
            >
              模型设置
            </button>
          </div>

          <div className="ai-mode-options" aria-label="讲解档位">
            {EXPLAIN_MODES.map((mode) => (
              <button
                key={mode.key}
                type="button"
                className={aiMode === mode.key ? 'is-selected' : ''}
                aria-pressed={aiMode === mode.key}
                onClick={() => {
                  setAiMode(mode.key)
                  setAiError('')
                  setAiText('')
                }}
                disabled={aiLoading}
              >
                {mode.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            className="ai-explain-button"
            onClick={askAi}
            disabled={aiLoading}
          >
            {aiLoading
              ? 'AI 正在思考…'
              : `让 AI 给${
                  EXPLAIN_MODES.find((mode) => mode.key === aiMode)?.label ||
                  '思路'
                }`}
          </button>

          {aiError && (
            <div className="ai-error" role="alert">
              <span>{aiError}</span>
              {aiError === '还没填模型密钥' && (
                <button type="button" onClick={onOpenSettings}>
                  去设置
                </button>
              )}
            </div>
          )}

          {aiText && (
            <div className="ai-answer" aria-live="polite">
              <span className="section-label">AI 讲解</span>
              <Formula text={aiText} />
            </div>
          )}
        </section>
      </section>
    </main>
  )
}
