import { useEffect, useMemo, useState } from 'react'
import './App.css'
import Formula from './components/Formula'
import PracticePage from './components/PracticePage'
import PracticeListPage from './components/PracticeListPage'
import ProfilePage from './components/ProfilePage'
import SettingsPage from './components/SettingsPage'
import SiteNav from './components/SiteNav'
import {
  countQuestions,
  getAttempts,
  getQuestions,
  putQuestions,
  setMeta,
} from './lib/localdb'
import {
  LOCAL_USER_ID,
  practicePlan,
  recalcMastery,
} from './lib/recommend'

let libraryPromise

async function loadLibrary() {
  const currentCount = await countQuestions()

  if (currentCount === 0) {
    const response = await fetch(`${import.meta.env.BASE_URL}seed-questions.json`)

    if (!response.ok) {
      throw new Error(`题库种子加载失败（HTTP ${response.status}）`)
    }

    const seedQuestions = await response.json()
    if (!Array.isArray(seedQuestions) || seedQuestions.length === 0) {
      throw new Error('题库种子文件格式不正确')
    }

    await putQuestions(seedQuestions)
    await setMeta('seeded', 1)
    await setMeta('questionCount', seedQuestions.length)
    await setMeta('seededAt', new Date().toISOString())
  }

  return getQuestions()
}

function beginLibraryLoad() {
  if (!libraryPromise) {
    libraryPromise = loadLibrary().catch((error) => {
      libraryPromise = undefined
      throw error
    })
  }

  return libraryPromise
}

const typeLabels = {
  calc: '计算题',
  proof: '证明题',
  single: '选择题',
}

const chineseDigits = {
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

function chapterNumber(chapter) {
  const match = /^第([一二三四五六七八九十\d]+)章/.exec(chapter || '')
  if (!match) return 999
  return Number(match[1]) || chineseDigits[match[1]] || 999
}

function groupByChapter(questions) {
  const groups = new Map()

  questions.forEach((question) => {
    const chapter = question.chapter || '未分类'
    if (!groups.has(chapter)) groups.set(chapter, [])
    groups.get(chapter).push(question)
  })

  return Array.from(groups, ([chapter, items]) => ({ chapter, items })).sort(
    (a, b) =>
      chapterNumber(a.chapter) - chapterNumber(b.chapter) ||
      a.chapter.localeCompare(b.chapter, 'zh-CN'),
  )
}

function routeFromHash() {
  const hash = window.location.hash
  const [path, query = ''] = hash.split('?', 2)
  if (path === '#/practice-list') {
    return { page: 'practice-list' }
  }
  if (path === '#/profile') return { page: 'profile' }
  if (path === '#/settings') {
    const params = new URLSearchParams(query)
    const requested = params.get('return') || '/'
    const returnHash =
      requested.startsWith('/') && !requested.startsWith('//')
        ? requested
        : '/'
    return {
      page: 'settings',
      returnHash,
      notice: params.get('notice') || '',
    }
  }
  const prefix = '#/practice/'
  if (!hash.startsWith(prefix)) return { page: 'library' }
  try {
    const [rawId, query = ''] = hash.slice(prefix.length).split('?', 2)
    return {
      page: 'practice',
      questionId: decodeURIComponent(rawId),
      fromPracticeList:
        new URLSearchParams(query).get('from') === 'practice-list',
    }
  } catch {
    return { page: 'practice' }
  }
}

function App() {
  const [questions, setQuestions] = useState([])
  const [status, setStatus] = useState('loading')
  const [error, setError] = useState('')
  const [route, setRoute] = useState(routeFromHash)
  const [generatingPlan, setGeneratingPlan] = useState(false)
  const [planError, setPlanError] = useState('')
  const [online, setOnline] = useState(() => navigator.onLine)

  useEffect(() => {
    let active = true

    beginLibraryLoad()
      .then((loadedQuestions) => {
        if (!active) return
        setQuestions(loadedQuestions)
        setStatus('ready')
      })
      .catch((loadError) => {
        if (!active) return
        setError(loadError.message || '题库加载失败')
        setStatus('error')
      })

    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    const handleOnline = () => setOnline(true)
    const handleOffline = () => setOnline(false)

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
    }
  }, [])

  useEffect(() => {
    const handleHashChange = () => {
      setRoute(routeFromHash())
      window.scrollTo(0, 0)
    }

    window.addEventListener('hashchange', handleHashChange)
    return () => window.removeEventListener('hashchange', handleHashChange)
  }, [])

  const chapters = useMemo(() => groupByChapter(questions), [questions])
  const selectedQuestion = route.questionId
    ? questions.find((question) => question.id === route.questionId)
    : null

  function openQuestion(id, fromPracticeList = false) {
    const suffix = fromPracticeList ? '?from=practice-list' : ''
    window.location.hash = `/practice/${encodeURIComponent(id)}${suffix}`
  }

  function returnToLibrary() {
    window.location.hash = '/'
  }

  function returnFromPractice() {
    window.location.hash = route.fromPracticeList ? '/practice-list' : '/'
  }

  function openSettings(
    returnHash = window.location.hash.slice(1) || '/',
    notice = '',
  ) {
    const query = new URLSearchParams({ return: returnHash })
    if (notice) query.set('notice', notice)
    window.location.hash = `/settings?${query.toString()}`
  }

  async function generatePracticeSheet() {
    if (generatingPlan) return
    setGeneratingPlan(true)
    setPlanError('')
    try {
      const attempts = await getAttempts()
      const mode = attempts.length === 0 ? 'diagnostic' : 'recommended'
      await recalcMastery(LOCAL_USER_ID)
      const plan = await practicePlan(LOCAL_USER_ID, 8)
      if (!plan.practice.length) {
        throw new Error('题库里没有可推荐的题目')
      }
      const createdAt = new Date().toISOString()
      const savedPlan = {
        questionIds: plan.practice.map((item) => item.id),
        createdAt,
        mode,
        requested: 8,
        available: plan.available,
        shortfall: plan.shortfall,
      }
      await setMeta('currentPracticePlan', savedPlan)
      window.location.hash = '/practice-list'
      return savedPlan
    } catch (generateError) {
      setPlanError(generateError.message || '练习单生成失败')
      throw generateError
    } finally {
      setGeneratingPlan(false)
    }
  }

  async function refreshQuestionBank() {
    const loadedQuestions = await getQuestions()
    setQuestions(loadedQuestions)
    return loadedQuestions.length
  }

  if (status === 'ready' && route.page === 'practice') {
    if (selectedQuestion) {
      return (
        <>
          <PracticePage
            key={selectedQuestion.id}
            question={selectedQuestion}
            onBack={returnFromPractice}
            backLabel={route.fromPracticeList ? '返回练习单' : '返回题库'}
            offerPlanReturn={route.fromPracticeList}
            onOpenSettings={(notice) =>
              openSettings(window.location.hash.slice(1) || '/', notice)
            }
          />
          <SiteNav active="library" />
        </>
      )
    }

    return (
      <>
        <main className="page">
          <section className="state-card state-card-error" role="alert">
            <strong>没有找到这道题</strong>
            <span>题目可能已经更新或下架。</span>
            <button type="button" onClick={returnFromPractice}>
              {route.fromPracticeList ? '返回练习单' : '返回题库'}
            </button>
          </section>
        </main>
        <SiteNav active="library" />
      </>
    )
  }

  if (status === 'ready' && route.page === 'practice-list') {
    return (
      <>
        <PracticeListPage
          questions={questions}
          onBack={returnToLibrary}
          onGenerate={generatePracticeSheet}
          onOpenQuestion={(id) => openQuestion(id, true)}
        />
        <SiteNav active="library" />
      </>
    )
  }

  if (status === 'ready' && route.page === 'profile') {
    return <ProfilePage onBack={returnToLibrary} />
  }

  if (status === 'ready' && route.page === 'settings') {
    return (
      <SettingsPage
        notice={route.notice}
        onQuestionsChanged={refreshQuestionBank}
        onBack={() => {
          window.location.hash = route.returnHash
        }}
        backLabel={
          route.returnHash.startsWith('/practice')
            ? '返回做题'
            : route.returnHash === '/profile'
              ? '返回档案'
              : '返回题库'
        }
      />
    )
  }

  return (
    <main className="page">
      <SiteNav active="library" />
      <header className="hero">
        <div className="hero-topline">
          <span className="eyebrow">GAOSHU MOBILE</span>
          <span className={`network-state ${online ? '' : 'is-offline'}`}>
            {online ? '在线' : '离线阅读'}
          </span>
        </div>
        <h1>
          {status === 'ready' ? `题库共 ${questions.length} 道题` : '题库加载中'}
        </h1>
        <p>题库保存在本机，断网也能继续看。</p>
        {status === 'ready' && (
          <div className="hero-actions">
            <button
              type="button"
              className="hero-primary-action"
              onClick={() => {
                generatePracticeSheet().catch(() => {})
              }}
              disabled={generatingPlan}
            >
              {generatingPlan ? '正在生成…' : '生成练习单'}
              <span aria-hidden="true">→</span>
            </button>
            {planError && <span className="hero-error">{planError}</span>}
          </div>
        )}
      </header>

      {status === 'loading' && (
        <section className="state-card" aria-live="polite">
          <span className="loader" aria-hidden="true" />
          <strong>正在准备本地题库</strong>
          <span>首次打开需要几秒钟。</span>
        </section>
      )}

      {status === 'error' && (
        <section className="state-card state-card-error" role="alert">
          <strong>题库没有加载成功</strong>
          <span>{error}</span>
          <button type="button" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </section>
      )}

      {status === 'ready' && (
        <div className="chapters">
          {chapters.map(({ chapter, items }) => (
            <section className="chapter" key={chapter}>
              <div className="chapter-heading">
                <h2>{chapter}</h2>
                <span>{items.length} 题</span>
              </div>

              <div className="question-list">
                {items.map((question) => (
                  <article className="question-card" key={question.id}>
                    <button
                      className="question-trigger"
                      type="button"
                      onClick={() => openQuestion(question.id)}
                    >
                      <span className="question-meta">
                        <span className="level-badge">L{question.level}</span>
                        <span>{typeLabels[question.type] || question.type}</span>
                        <span className="kp-label">
                          {question.kp || '未标知识点'}
                        </span>
                      </span>
                      <span className="question-text">
                        <Formula text={question.stem} />
                      </span>
                      <span className="toggle-hint">
                        <span>{question.source || '来源未标注'}</span>
                        <span className="open-question">
                          开始做题
                          <span aria-hidden="true">→</span>
                        </span>
                      </span>
                    </button>
                  </article>
                ))}
              </div>
            </section>
          ))}
        </div>
      )}
    </main>
  )
}

export default App
