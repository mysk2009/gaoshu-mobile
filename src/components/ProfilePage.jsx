import { useEffect, useMemo, useState } from 'react'
import Formula from './Formula'
import SiteNav from './SiteNav'
import {
  LOCAL_USER_ID,
  profileDetails,
  recalcMastery,
} from '../lib/recommend'

const CHAPTER_NUMBERS = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
}

function chapterOrder(chapter) {
  const match = /^第([一二三四五六七八九十\d]+)章/.exec(chapter || '')
  if (!match) return 999
  return Number(match[1]) || CHAPTER_NUMBERS[match[1]] || 999
}

function formatDate(value) {
  if (!value) return '日期未知'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return String(value).slice(0, 16)
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

function percent(value) {
  if (value === null || value === undefined) return '—'
  return `${Math.round(Number(value) * 100)}%`
}

function masteryPercent(value) {
  return Math.max(0, Math.min(100, Math.round(Number(value || 0) * 100)))
}

function solutionSteps(question) {
  return Array.isArray(question.solution)
    ? question.solution
    : question.solution
      ? [question.solution]
      : []
}

function WrongQuestion({ item }) {
  const steps = solutionSteps(item.question)
  return (
    <details className="wrong-question">
      <summary>
        <span className="wrong-question-copy">
          <span className="wrong-question-meta">
            <span className="level-badge">L{item.question.level}</span>
            <span>{item.question.chapter}</span>
            <span>{item.question.kp}</span>
          </span>
          <span className="wrong-question-stem">
            <Formula text={item.question.stem} />
          </span>
        </span>
        <span className="details-chevron" aria-hidden="true">
          +
        </span>
      </summary>
      <div className="wrong-question-body">
        <div>
          <span className="section-label">标准答案</span>
          <Formula text={item.question.answer} />
        </div>
        <div>
          <span className="section-label">解析</span>
          {steps.length ? (
            steps.map((step, index) => (
              <p key={index} className="wrong-solution-step">
                <Formula text={step} />
              </p>
            ))
          ) : (
            <p className="empty-solution">这道题暂未录入解析。</p>
          )}
        </div>
        <span className="wrong-last-at">
          最近做错：{formatDate(item.last_at)}
        </span>
      </div>
    </details>
  )
}

export default function ProfilePage({ onBack }) {
  const [data, setData] = useState(null)
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        await recalcMastery(LOCAL_USER_ID)
        const details = await profileDetails(LOCAL_USER_ID)
        if (!active) return
        setData(details)
        setStatus('ready')
      } catch (loadError) {
        if (!active) return
        setError(loadError.message || '档案读取失败')
        setStatus('error')
      }
    })()
    return () => {
      active = false
    }
  }, [])

  const chapters = useMemo(() => {
    const groups = new Map()
    for (const topic of data?.topics || []) {
      const chapter = topic.chapter || '未分类'
      if (!groups.has(chapter)) groups.set(chapter, [])
      groups.get(chapter).push(topic)
    }
    return [...groups.entries()]
      .map(([chapter, topics]) => ({
        chapter,
        topics: topics.sort(
          (left, right) =>
            left.mastery - right.mastery ||
            left.kp.localeCompare(right.kp, 'zh-CN'),
        ),
      }))
      .sort(
        (left, right) =>
          chapterOrder(left.chapter) - chapterOrder(right.chapter),
      )
  }, [data])

  return (
    <main className="page profile-page">
      <SiteNav active="profile" />

      <header className="profile-hero">
        <div>
          <span className="eyebrow">LOCAL LEARNING PROFILE</span>
          <h1>个人档案</h1>
          <p>所有统计在本机计算；掌握度沿用电脑版的指数更新与遗忘衰减。</p>
        </div>
        <button
          type="button"
          className="profile-settings-button"
          onClick={() => {
            window.location.hash = '/settings?return=%2Fprofile'
          }}
        >
          模型设置
        </button>
      </header>

      {status === 'loading' && (
        <section className="state-card" aria-live="polite">
          <span className="loader" aria-hidden="true" />
          <strong>正在计算本地档案</strong>
        </section>
      )}

      {status === 'error' && (
        <section className="state-card state-card-error" role="alert">
          <strong>档案没有加载成功</strong>
          <span>{error}</span>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </section>
      )}

      {status === 'ready' && data && (
        <>
          <section className="profile-stats" aria-label="总体学习数据">
            <div>
              <strong>{data.overall.done}</strong>
              <span>已做题</span>
            </div>
            <div>
              <strong>{percent(data.overall.correct_rate)}</strong>
              <span>正确率</span>
            </div>
            <div>
              <strong>{data.overall.mastered}</strong>
              <span>已掌握知识点</span>
            </div>
            <div>
              <strong>{data.overall.wrong}</strong>
              <span>错题本</span>
            </div>
          </section>

          <section className="profile-section">
            <div className="profile-section-heading">
              <div>
                <span className="eyebrow">MASTERY</span>
                <h2>各知识点掌握度</h2>
              </div>
              <span className="profile-threshold">
                掌握度 ≥ 0.60 记为已掌握
              </span>
            </div>
            <p className="profile-section-note">
              当前值按 {data.half_life_days} 天半衰期，根据最近一次练习时间衰减。
            </p>

            {chapters.length === 0 ? (
              <div className="profile-empty">还没有掌握度数据，先做几道题。</div>
            ) : (
              <div className="mastery-chapters">
                {chapters.map((group) => (
                  <section className="mastery-chapter" key={group.chapter}>
                    <h3>{group.chapter}</h3>
                    <div className="mastery-list">
                      {group.topics.map((topic) => {
                        const value = masteryPercent(topic.mastery)
                        return (
                          <div
                            className="mastery-row"
                            key={topic.kp}
                            data-mastery={topic.mastery}
                          >
                            <span className="mastery-name">{topic.kp}</span>
                            <span
                              className="mastery-track"
                              role="progressbar"
                              aria-label={`${topic.kp} 掌握度`}
                              aria-valuemin="0"
                              aria-valuemax="100"
                              aria-valuenow={value}
                            >
                              <span
                                className={
                                  topic.mastery >= 0.6
                                    ? 'mastery-fill is-mastered'
                                    : 'mastery-fill'
                                }
                                style={{ width: `${value}%` }}
                              />
                            </span>
                            <span className="mastery-value">
                              {topic.mastery.toFixed(2)}
                            </span>
                            <span className="mastery-meta">
                              {topic.attempts} 次作答 ·{' '}
                              {topic.mastery_last_days === null
                                ? '暂无练习日期'
                                : `上次练习 ${topic.mastery_last_days} 天前`}
                            </span>
                          </div>
                        )
                      })}
                    </div>
                  </section>
                ))}
              </div>
            )}
          </section>

          <section className="profile-section">
            <div className="profile-section-heading">
              <div>
                <span className="eyebrow">WRONG BOOK</span>
                <h2>错题本</h2>
              </div>
              <span className="profile-threshold">{data.overall.wrong} 道</span>
            </div>
            <div className="wrong-groups">
              {data.wrong_book.map((group) => (
                <section className="wrong-group" key={group.key}>
                  <div className="wrong-group-heading">
                    <h3>{group.label}</h3>
                    <span>{group.items.length}</span>
                  </div>
                  {group.items.length ? (
                    group.items.map((item) => (
                      <WrongQuestion key={item.id} item={item} />
                    ))
                  ) : (
                    <p className="wrong-group-empty">暂无这一类错题</p>
                  )}
                </section>
              ))}
            </div>
          </section>

          <section className="profile-section">
            <div className="profile-section-heading">
              <div>
                <span className="eyebrow">RECENT</span>
                <h2>最近作答</h2>
              </div>
              <span className="profile-threshold">
                最近 {data.recent.length} 条
              </span>
            </div>
            {data.recent.length === 0 ? (
              <div className="profile-empty">还没有作答记录。</div>
            ) : (
              <div className="recent-list">
                {data.recent.map((attempt) => (
                  <article className="recent-item" key={attempt.id}>
                    <span
                      className={`recent-result is-${attempt.result}`}
                    >
                      {attempt.result === 'right' ? '答对' : '答错'}
                    </span>
                    <span className="recent-stem">
                      {attempt.question ? (
                        <Formula text={attempt.question.stem} />
                      ) : (
                        '题目已不在本地题库'
                      )}
                    </span>
                    <span className="recent-meta">
                      {attempt.seconds ?? 0} 秒 · {formatDate(attempt.created_at)}
                    </span>
                  </article>
                ))}
              </div>
            )}
          </section>

          <button type="button" className="secondary-wide-button" onClick={onBack}>
            返回题库
          </button>
        </>
      )}
    </main>
  )
}
