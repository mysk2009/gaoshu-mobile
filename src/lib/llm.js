export const LLM_STORAGE_KEY = 'gs_llm'
export const DEFAULT_LLM_BASE = 'https://api.deepseek.com'
export const DEFAULT_LLM_MODEL = 'deepseek-chat'

const MATH_ASSISTANT_SYSTEM_PROMPT = (
  '你是一位中国大学高等数学助教，学生使用的是同济版《高等数学》上册。' +
  '回答用中文，分步骤，术语准确，不编造题目条件。' +
  '所有数学式子（包括题干、答案、解析中的公式、变量、集合、区间、极限和积分式）' +
  '一律用 $...$ 行内 LaTeX 包裹；上下标只使用 ^{} / _{}，不要使用 Unicode 上下标。' +
  '公式编号不要用 \\tag；行内公式里不许写编号，需要编号时在文字里写「式(1)」。' +
  '填空横线统一写成「（　）」，不要输出下划线占位。' +
  '不要输出 Markdown 代码围栏；要求 JSON 时只给裸 JSON 对象。' +
  '不要输出全角乘号星、双美元公式定界符或竖排公式，确保中文和公式都不乱码。'
)

export const EXPLAIN_MODES = [
  {
    key: 'idea',
    label: '思路',
    prompt: '只讲切入点、关键知识点和解题路线，不展示完整推导，也不要直接给出最终答案。',
  },
  {
    key: 'hint',
    label: '提示',
    prompt: '给出由浅入深的分步提示，每步点到为止，不要直接给出最终答案。',
  },
  {
    key: 'full',
    label: '全过程',
    prompt: '给出完整、严谨的推导过程，明确最终答案，并指出最容易出错的地方。',
  },
]

function normalizedBase(value) {
  return String(value || DEFAULT_LLM_BASE).trim().replace(/\/+$/, '')
}

export function readLlmConfig() {
  try {
    const saved = JSON.parse(localStorage.getItem(LLM_STORAGE_KEY) || '{}')
    return {
      key: String(saved?.key || '').trim(),
      base: normalizedBase(saved?.base),
      model: String(saved?.model || DEFAULT_LLM_MODEL).trim(),
    }
  } catch {
    return {
      key: '',
      base: DEFAULT_LLM_BASE,
      model: DEFAULT_LLM_MODEL,
    }
  }
}

export function saveLlmConfig(config) {
  const saved = {
    key: String(config?.key || '').trim(),
    base: normalizedBase(config?.base),
    model: String(config?.model || DEFAULT_LLM_MODEL).trim(),
  }
  localStorage.setItem(LLM_STORAGE_KEY, JSON.stringify(saved))
  return saved
}

export function clearLlmConfig() {
  localStorage.removeItem(LLM_STORAGE_KEY)
}

function validatedBase(base) {
  let url
  try {
    url = new URL(normalizedBase(base))
  } catch {
    throw new Error('模型接口地址格式不正确')
  }
  if (url.protocol !== 'https:' || url.hostname !== 'api.deepseek.com') {
    throw new Error('模型接口地址必须是 https://api.deepseek.com')
  }
  return url.href.replace(/\/+$/, '')
}

function questionContext(question) {
  const solution = Array.isArray(question.solution)
    ? question.solution
    : question.solution
      ? [question.solution]
      : []
  const options = Array.isArray(question.options)
    ? question.options.map((option) => String(option || '').trim()).filter(Boolean)
    : []
  return [
    `题目：${question.stem || ''}`,
    options.length
      ? `选项：\n${options
          .map((option, index) => `${String.fromCharCode(65 + index)}. ${option}`)
          .join('\n')}`
      : '',
    question.answer ? `标准答案：${question.answer}` : '',
    solution.length ? `参考解析：\n${solution.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
}

function recentHistory(history) {
  const rows = Array.isArray(history)
    ? history
        .filter((item) => item && ['user', 'assistant'].includes(item.role))
        .map((item) => ({ role: item.role, content: String(item.content || '').trim() }))
        .filter((item) => item.content)
    : []
  // “6 轮”按一轮问答两条消息计算。
  return rows.slice(-12)
}

async function chatRequestError(response) {
  let detail = ''
  try {
    const data = await response.json()
    detail = data?.error?.message ? `：${data.error.message}` : ''
  } catch {
    // 非 JSON 错误体不展示，避免把无关内容带进页面。
  }
  if (response.status === 401) {
    return new Error('模型接口返回 HTTP 401：API Key 不正确或已失效')
  }
  return new Error(`模型接口返回 HTTP ${response.status}${detail}`)
}

export async function explainQuestion(question, modeKey, signal) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('还没填模型密钥')

  const mode =
    EXPLAIN_MODES.find((item) => item.key === modeKey) || EXPLAIN_MODES[0]
  const base = validatedBase(config.base)
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify({
      model: config.model || DEFAULT_LLM_MODEL,
      stream: false,
      temperature: 0.25,
      messages: [
        {
          role: 'system',
          content:
            '你是考研数学辅导老师。只围绕当前题目回答，使用中文。' +
            '所有数学公式必须用 LaTeX 的 $...$ 或 $$...$$ 包裹，保留变量和上下标。' +
            '不要输出代码块或 Markdown 表格。' +
            '参考解析只用于校验，不要机械照抄。',
        },
        {
          role: 'user',
          content: `${mode.prompt}\n\n${questionContext(question)}`,
        },
      ],
    }),
  })

  if (!response.ok) {
    throw await chatRequestError(response)
  }

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (!String(content || '').trim()) {
    throw new Error('模型没有返回讲解内容')
  }
  return String(content).trim()
}

export async function followupQuestion(question, history, userText, signal) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('还没填模型密钥')
  const questionText = String(userText || '').trim()
  if (!questionText) throw new Error('请先输入追问内容')

  const base = validatedBase(config.base)
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify({
      model: config.model || DEFAULT_LLM_MODEL,
      stream: false,
      temperature: 0.25,
      messages: [
        {
          role: 'system',
          content:
            '你是考研数学助教。只回答与当前这道题相关的问题，使用中文，回答简洁。' +
            '所有数学公式必须用 LaTeX 的 $...$ 或 $$...$$ 包裹。' +
            '标准答案和参考解析只用于校验，不要机械照抄。\n\n' +
            `当前题目与参考资料：\n${questionContext(question)}`,
        },
        ...recentHistory(history),
        { role: 'user', content: questionText },
      ],
    }),
  })

  if (!response.ok) throw await chatRequestError(response)

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (!String(content || '').trim()) {
    throw new Error('模型没有返回追问内容')
  }
  return { text: String(content).trim() }
}

/**
 * Let the model rank candidates that the local rule engine has already found.
 * Only lightweight metadata and a short stem excerpt are sent; answers and
 * solutions stay on the device.
 */
export async function pickQuestions(
  candidates,
  profileSummary,
  want = 8,
  mode = "profile",
  plan = "",
  request = "",
  signal,
) {
  const config = readLlmConfig()
  if (!config.key) {
    return { mode: 'rules', fallback: true, code: 'no_key', picked: [] }
  }

  const candidateInputs = []
  const rawCandidates = (Array.isArray(candidates) ? candidates : [])
    .filter((item) => String(item?.id ?? '').trim())
  if (mode === 'plan' || mode === 'custom') {
    const groups = new Map()
    for (const item of rawCandidates) {
      const type = String(item?.type ?? '')
      if (!groups.has(type)) groups.set(type, [])
      groups.get(type).push(item)
    }
    const queues = [...groups.values()]
    while (
      candidateInputs.length < 100 &&
      queues.some((queue) => queue.length)
    ) {
      for (const queue of queues) {
        const item = queue.shift()
        if (item) candidateInputs.push(item)
        if (candidateInputs.length >= 100) break
      }
    }
  } else {
    candidateInputs.push(...rawCandidates.slice(0, 100))
  }

  const candidateRows = []
  const allowed = new Set()
  for (const item of candidateInputs) {
    const id = String(item?.id ?? '').trim()
    if (!id || allowed.has(id)) continue
    allowed.add(id)
    candidateRows.push({
      id,
      kp: String(item?.kp ?? item?.kp_main ?? ''),
      type: String(item?.type ?? ''),
      level: Number(item?.level),
      source: Array.from(String(item?.source ?? '')).slice(0, 24).join(''),
      stem: Array.from(String(item?.stem ?? '')).slice(0, 60).join(''),
      p_correct: Number(item?.p_correct),
      tag: String(item?.tag ?? ''),
    })
  }

  const count = Math.max(0, Math.min(30, Number.parseInt(want, 10) || 0))
  if (!candidateRows.length || !count) {
    return { mode: 'rules', fallback: true, code: 'llm_error', picked: [] }
  }

  const systemPrompt = [
    MATH_ASSISTANT_SYSTEM_PROMPT,
    '你只输出严格的 JSON 对象，不要任何额外文字。',
  ].join('\n')
  const profileText = JSON.stringify(profileSummary || {})
  const profileExcerpt = Array.from(profileText).slice(0, 2000).join('')
  const userPromptParts = [
    `学生档案摘要：\n${profileExcerpt}`,
    `候选题目（只能从这里挑）：\n${JSON.stringify(candidateRows)}`,
    `必须挑满 ${count} 道（少给不算完成任务），按补缺口优先。`,
    '只输出 JSON：{"picked":[{"id":"...","why":"一句话理由（20字内）"}]}',
  ]
  if (mode === 'plan') {
    userPromptParts.push(
      `本次选题用途：${plan}。考研偏综合与计算/证明；期末考偏基础与章节均衡；补考偏容易与核心概念；竞赛偏技巧与综合；预习和基础薄弱偏基础题。`,
    )
  } else if (mode === 'custom') {
    userPromptParts.push(
      `本次选题的硬性要求（用户原话）：${request}。在候选里优先满足；做不到就挑最接近的，并在 why 里说明取舍。`,
    )
  }
  if (mode === 'plan' || mode === 'custom') {
    userPromptParts.push(
      '输出顺序就是做题顺序：先选择题(single)，再填空题(blank)，再计算题(calc)，最后证明题(proof)。',
    )
  }
  const userPrompt = userPromptParts.join('\n\n')

  try {
    const base = validatedBase(config.base)
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify({
        model: config.model || DEFAULT_LLM_MODEL,
        stream: false,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    })

    if (!response.ok) throw await chatRequestError(response)
    const data = await response.json()
    const content = String(data?.choices?.[0]?.message?.content || '').trim()
    if (!content) throw new Error('模型没有返回选题结果')

    const parsed = JSON.parse(content)
    if (!Array.isArray(parsed?.picked)) throw new Error('选题结果缺少 picked 数组')

    const seen = new Set()
    const picked = []
    for (const item of parsed.picked) {
      const id = String(item?.id ?? '').trim()
      const why = String(item?.why ?? '').trim()
      if (!allowed.has(id) || seen.has(id) || !why) continue
      seen.add(id)
      picked.push({ id, why: Array.from(why).slice(0, 60).join('') })
      if (picked.length >= count) break
    }
    if (!picked.length) throw new Error('选题结果没有有效候选')
    const typeOrder = { single: 0, blank: 1, calc: 2, proof: 3 }
    const typeById = new Map(
      candidateRows.map((row) => [row.id, row.type]),
    )
    picked.sort(
      (left, right) =>
        (typeOrder[typeById.get(left.id)] ?? 9) -
        (typeOrder[typeById.get(right.id)] ?? 9),
    )
    return { mode: 'ai', fallback: false, picked }
  } catch {
    return { mode: 'rules', fallback: true, code: 'llm_error', picked: [] }
  }
}
