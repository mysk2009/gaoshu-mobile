import { useEffect, useMemo, useState } from 'react'
import AnimatedNumber from './AnimatedNumber'
import Formula from './Formula'
import ExportDialog from './ExportDialog'
import { getAttempts, getMeta } from '../lib/localdb'

const TYPE_LABELS = {
  calc: '计算题',
  proof: '证明题',
  single: '选择题',
  judge: '判断题',
  truefalse: '判断题',
  blank: '填空题',
}

function attemptIsCurrent(attempt, plan) {
  const createdAt = Date.parse(attempt.createdAt || '')
  const startedAt = Date.parse(plan.createdAt || '')
  return (
    Number.isFinite(createdAt) &&
    Number.isFinite(startedAt) &&
    createdAt >= startedAt
  )
}

export default function PracticeListPage({
  questions,
  onBack,
  onGenerate,
  onOpenQuestion,
}) {
  const [plan, setPlan] = useState(null)
  const [attempts, setAttempts] = useState([])
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [generating, setGenerating] = useState(false)
  const [exportOpen, setExportOpen] = useState(false)

  useEffect(() => {
    let active = true

    Promise.all([getMeta('currentPracticePlan'), getAttempts()])
      .then(([savedPlan, savedAttempts]) => {
        if (!active) return
        setPlan(savedPlan)
        setAttempts(savedAttempts)
        setStatus(savedPlan ? 'ready' : 'empty')
      })
      .catch((loadError) => {
        if (!active) return
        setError(loadError.message || '练习单读取失败')
        setStatus('error')
      })

    return () => {
      active = false
    }
  }, [])

  const items = useMemo(() => {
    if (!plan) return []
    const byId = new Map(questions.map((question) => [question.id, question]))
    return plan.questionIds.map((id) => {
      const question = byId.get(id) || null
      const relevantAttempts = attempts
        .filter(
          (attempt) =>
            attempt.questionId === id && attemptIsCurrent(attempt, plan),
        )
        .sort(
          (left, right) =>
            Date.parse(right.createdAt || 0) -
            Date.parse(left.createdAt || 0),
        )
      return {
        id,
        question,
        attempt: relevantAttempts[0] || null,
      }
    })
  }, [attempts, plan, questions])

  const printDate = useMemo(
    () =>
      new Intl.DateTimeFormat('zh-CN', {
        year: 'numeric',
        month: 'long',
        day: 'numeric',
      }).format(new Date()),
    [],
  )

  const completed = items.filter((item) => item.attempt)
  const correct = completed.filter(
    (item) => item.attempt.result === 'right',
  ).length
  const allDone = items.length > 0 && completed.length === items.length

  async function generateAnother() {
    setGenerating(true)
    setError('')
    try {
      const nextPlan = await onGenerate()
      if (nextPlan) {
        setPlan(nextPlan)
        setAttempts(await getAttempts())
        setStatus('ready')
      }
    } catch (generateError) {
      setError(generateError.message || '练习单生成失败')
    } finally {
      setGenerating(false)
    }
  }

  if (status === 'loading') {
    return (
      <main className="page practice-list-page">
        <section className="state-card" aria-live="polite">
          <span className="loader" aria-hidden="true" />
          <strong>正在读取练习单</strong>
        </section>
        <section className="motion-skeleton-list" aria-hidden="true">
          {[0, 1, 2].map((item) => (
            <div className="skeleton-card motion-skeleton-card" key={item}>
              <div className="motion-skeleton-meta">
                <span />
                <span />
              </div>
              <span className="motion-skeleton-line is-wide" />
              <span className="motion-skeleton-line" />
              <span className="motion-skeleton-line is-short" />
            </div>
          ))}
        </section>
      </main>
    )
  }

  if (status === 'error') {
    return (
      <main className="page practice-list-page">
        <section className="state-card state-card-error" role="alert">
          <strong>练习单没有加载成功</strong>
          <span>{error}</span>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </section>
      </main>
    )
  }

  if (status === 'empty' || !plan) {
    return (
      <main className="page practice-list-page">
        <nav className="practice-nav">
          <button type="button" className="back-button" onClick={onBack}>
            <span aria-hidden="true">←</span>
            返回题库
          </button>
        </nav>
        <section className="state-card">
          <strong>还没有练习单</strong>
          <span>按你的本地作答记录生成一组 8 道题。</span>
          {error && <span className="form-error">{error}</span>}
          <button type="button" onClick={generateAnother} disabled={generating}>
            {generating ? '正在生成…' : '生成练习单'}
          </button>
        </section>
      </main>
    )
  }

  return (
    <main className="page practice-list-page">
      <nav className="practice-nav">
        <button type="button" className="back-button" onClick={onBack}>
          <span aria-hidden="true">←</span>
          返回题库
        </button>
        <span className="practice-list-kicker">练习单</span>
      </nav>

      <section className="print-sheet-header" aria-hidden="true">
        <span>GAOSHU MOBILE · PRACTICE SHEET</span>
        <h1>练习单 · {printDate} · 共 {items.length} 道</h1>
        <p>姓名：____________________　得分：________</p>
      </section>

      <header className="practice-list-hero">
        <div>
          <span className="eyebrow">
            {plan.mode === 'diagnostic' ? '新同学 · 诊断起点' : '围绕掌握度组题'}
          </span>
          <h1>{allDone ? '这一单完成了' : `今日练习 · ${items.length} 道`}</h1>
          <p>
            {allDone
              ? '下面保留本次结果，也可以按最新记录再生成一单。'
              : plan.mode === 'diagnostic'
                ? '尚无作答记录，先按统一基线选出一组难度适中的诊断练习。'
                : '已按薄弱知识点、目标难度和最近错因排好顺序。'}
          </p>
        </div>
        <div className="practice-progress-number" aria-label={`已完成 ${completed.length} / ${items.length}`}>
          <strong>
            <AnimatedNumber value={`${completed.length}/${items.length}`} />
          </strong>
          <span>已完成</span>
        </div>
        <div
          className="practice-progress-track"
          role="progressbar"
          aria-valuemin="0"
          aria-valuemax={items.length}
          aria-valuenow={completed.length}
        >
          <span
            style={{
              width: `${items.length ? (completed.length / items.length) * 100 : 0}%`,
            }}
          />
        </div>
      </header>

      {allDone && (
        <section className="practice-summary" aria-live="polite">
          <span>本轮结果</span>
          <strong>
            {correct} 对 · {items.length - correct} 错
          </strong>
          <p>
            正确率{' '}
            <AnimatedNumber value={`${Math.round((correct / items.length) * 100)}%`} />
          </p>
        </section>
      )}

      <section className="practice-list" aria-label="练习单题目">
        {items.map(({ id, question, attempt }, index) => {
          const state = attempt?.result === 'right' ? 'right' : attempt ? 'wrong' : 'pending'
          return (
            <article
              className={`practice-list-item is-${state}`}
              key={id}
            >
              <button
                type="button"
                className="practice-list-trigger"
                onClick={() => onOpenQuestion(id)}
                disabled={!question}
              >
                <span className="practice-order">
                  {String(index + 1).padStart(2, '0')}
                </span>
                <span className="practice-list-copy">
                  <span className="question-meta">
                    <span className="level-badge">L{question?.level ?? '?'}</span>
                    <span>
                      {TYPE_LABELS[question?.type] || question?.type || '未分类'}
                    </span>
                    {question?.kp && (
                      <span className="kp-label">{question.kp}</span>
                    )}
                  </span>
                  <span className="practice-stem">
                    {question ? (
                      <Formula text={question.stem} />
                    ) : (
                      '题目已不在本地题库'
                    )}
                  </span>
                  <span className="print-answer-block" aria-hidden="true">
                    答题区
                  </span>
                </span>
                <span className={`practice-state state-${state}`}>
                  {state === 'right'
                    ? '答对'
                    : state === 'wrong'
                      ? '待巩固'
                      : '开始'}
                </span>
              </button>
            </article>
          )
        })}
      </section>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="practice-list-actions">
        <button
          type="button"
          className="primary-button print-export-button"
          onClick={() => setExportOpen(true)}
          disabled={items.length === 0}
        >
          导出 PDF
        </button>
        <button
          type="button"
          className="secondary-wide-button"
          onClick={generateAnother}
          disabled={generating}
        >
          {generating ? '正在按最新记录生成…' : '按最新记录再生成一单'}
        </button>
      </div>
      <p className="print-tip">
        导出会把当前练习单生成一个 PDF 文件，存到手机的“下载”里。
      </p>

      {exportOpen && (
        <ExportDialog
          ids={items.map((item) => item.id)}
          title="导出当前练习单"
          defaultMode="paper"
          onClose={() => setExportOpen(false)}
        />
      )}
    </main>
  )
}
