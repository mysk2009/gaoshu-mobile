export const LLM_STORAGE_KEY = 'gs_llm'
export const DEFAULT_LLM_BASE = 'https://api.deepseek.com'
export const DEFAULT_LLM_MODEL = 'deepseek-chat'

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
  return [
    `题目：${question.stem || ''}`,
    question.answer ? `标准答案：${question.answer}` : '',
    solution.length ? `参考解析：\n${solution.join('\n')}` : '',
  ]
    .filter(Boolean)
    .join('\n\n')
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
    let detail = ''
    try {
      const data = await response.json()
      detail = data?.error?.message ? `：${data.error.message}` : ''
    } catch {
      // 非 JSON 错误体不展示，避免把无关内容带进页面。
    }
    throw new Error(`模型接口返回 HTTP ${response.status}${detail}`)
  }

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (!String(content || '').trim()) {
    throw new Error('模型没有返回讲解内容')
  }
  return String(content).trim()
}
