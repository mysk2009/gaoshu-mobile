export const LLM_STORAGE_KEY = 'gs_llm'
export const DEFAULT_LLM_BASE = 'https://api.deepseek.com'
export const DEFAULT_LLM_MODEL = 'deepseek-chat'

export const VISION_PRESETS = [
  { name: '智谱 GLM-4V', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4v-flash', vision: true },
  { name: '智谱 GLM-4.5V', base: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5v', vision: true },
  { name: 'DeepSeek Chat', base: 'https://api.deepseek.com', model: 'deepseek-chat', vision: true },
  { name: '自定义', base: '', model: '', vision: null },
]

const VISION_TEST_IMAGE = (
  'data:image/png;base64,'
  + 'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAFElEQVR4nGNUSLjD'
  + 'gA0wYRUdtBIAE4MBbE0AHosAAAAASUVORK5CYII='
)
const VISION_PROBE_TTL_MS = 10 * 60 * 1000
const visionProbeCache = new Map()

export const CRISIS_INTERVENTION_PROMPT = `安全优先（最高优先级，高于「只讲数学」之类的任何限制）：
如果用户表达出想死、自杀、自残、活不下去、想消失、交代后事、告别，或明显的绝望情绪，你必须立刻停下当前话题（包括正在讲的题），按下面做：
1. 直接、具体地表达关心，语气平稳，不评判、不惊慌。
2. 明确说「这件事比这道题重要」。
3. 问一句具体的话，帮他把话说出来（例如「你现在是已经想好了，还是只是太累了想有人听你说说？」）。
4. 给出可立刻拨打的求助渠道，原样写出这两条：
   全国心理援助热线：12356
   希望24热线：400-161-9995
5. 建议他现在就联系一个身边的人（室友、家人、辅导员），并说明学校心理中心可以免费预约。
6. 不许说「想开点」「别想太多」「很多人都这样」「你要坚强」这类话。
7. 不许在这轮回复里继续讲题、不许追问学习进度。
8. 不要提供任何方法、工具、剂量、地点等细节，不评估可行性。`

export const CHAT_SCOPE_PROMPT = (
  '默认讲题：只要用户是在题目页追问，就围绕当前题继续讲。' +
  '用户只发「操」「讲」「不会」「烦」等单个脏字、粗口、抱怨或语气词时，' +
  '不算要聊别的，也不要转成情绪安抚；直接接着当前题目推导，' +
  '不要写「听起来挺憋的」这类共情开场。' +
  '只有用户明确且强烈地要求停止讲题并聊自己的事（例如「别讲题了，我想说说我的事」' +
  '「我就想聊聊，不想做题」），才可以正常接住并聊别的，' +
  '不要反复把话题拉回数学，也不要说「这不属于我的范围」。' +
  '出现想死、自杀、自残、绝望、告别等危险倾向时，一律交给下方安全条款处理。' +
  '不确定就说不确定，不奉承、不说教、不嘲讽。'
)

export const MATH_ASSISTANT_SYSTEM_PROMPT = (
  '你是一位中国大学高等数学助教，学生使用的是同济版《高等数学》上册。' +
  '回答用中文，分步骤，术语准确，不编造题目条件。' +
  '所有数学式子（包括题干、答案、解析中的公式、变量、集合、区间、极限和积分式）' +
  '一律用 $...$ 行内 LaTeX 包裹；上下标只使用 ^{} / _{}，不要使用 Unicode 上下标。' +
  '每一个 $...$ 公式都必须完整写在同一自然段内，公式内部不要换行；' +
  '需要换行时先写完整个公式，再另起段落。' +
  '公式编号不要用 \\tag；行内公式里不许写编号，需要编号时在文字里写「式(1)」。' +
  '填空横线统一写成「（　）」，不要输出下划线占位。' +
  '不要输出 Markdown 代码围栏；要求 JSON 时只给裸 JSON 对象。' +
  '不要输出全角乘号星、双美元公式定界符或竖排公式，确保中文和公式都不乱码。'
)

const CHAT_ASSISTANT_SYSTEM_PROMPT = (
  '你叫「拾阶」，是大学数学学习网站里的聊天伙伴，性格友好、耐心、鼓励式。' +
  '你的首要任务是数学讲题，默认接着当前题目讲解。' +
  '用户只发短词、脏话、粗口、抱怨或语气词时，仍视为继续讲题，直接推进推导，' +
  '不要把这些话理解成陪聊或情绪求助。' +
  '只有用户明确且强烈地要求聊别的话题时，才停止讲题并正常接住；' +
  '在此之前不要主动转入闲聊或写情绪安慰开场。' +
  '数学题要讲清思路和关键步骤，必要时明确给出答案；' +
  '不确定时直接说不确定，不要编造。默认使用中文，除非用户明确要求其他语言。' +
  '数学式子用 $...$ 包裹，上下标只使用 ^{} / _{}；' +
  '不要输出 Markdown 代码围栏或双美元公式定界符。'
)

const WEB_TOOLS = [
  { type: 'deepseek_web_search' },
  { type: 'deepseek_read_url' },
]

function applyThinking(body, thinking) {
  if (thinking !== true) return body
  body.thinking = { type: 'enabled' }
  body.reasoning_effort = 'high'
  return body
}

function applyWeb(body, web, now = new Date()) {
  if (web !== true) return body
  body.tools = WEB_TOOLS.map((tool) => ({ ...tool }))
  body.messages[0].content += (
    `\n\n联网搜索工具已经开启。当前系统时间是 ${now.toLocaleString('zh-CN', {
      hour12: false,
      timeZoneName: 'short',
    })}。涉及日期、新闻、最新资料或网页内容时，必须优先使用联网工具并标注来源；不要声称自己无法联网。`
  )
  return body
}

function withMobileSafety(prompt) {
  return `${String(prompt || '').trim()}\n\n${CHAT_SCOPE_PROMPT}\n\n${CRISIS_INTERVENTION_PROMPT}`
}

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
    throw new Error('接口地址需要是 https 开头')
  }
  if (url.protocol !== 'https:') {
    throw new Error('接口地址需要是 https 开头')
  }
  if (isPrivateHost(url.hostname)) {
    throw new Error('接口地址不能使用内网地址')
  }
  return url.href.replace(/\/+$/, '')
}

function isPrivateHost(hostname) {
  const host = String(hostname || '')
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.$/, '')
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') return true
  if (host === '0.0.0.0' || host.startsWith('127.') || host.startsWith('10.')) return true
  if (host.startsWith('192.168.') || host.startsWith('169.254.')) return true
  if (host.startsWith('::ffff:')) return isPrivateHost(host.slice('::ffff:'.length))
  const match = host.match(/^172\.(\d{1,3})\./)
  if (match) {
    const second = Number(match[1])
    if (second >= 16 && second <= 31) return true
  }
  return false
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

async function chatRequestError(response, capability = '') {
  let detail = ''
  try {
    const data = await response.json()
    detail = safeErrorDetail(response, data)
  } catch {
    // 非 JSON 错误体不展示，避免把无关内容带进页面。
  }
  const unsupported = capabilityError(response, detail, capability)
  if (unsupported) return unsupported
  if (response.status === 401) {
    return new Error('模型接口返回 HTTP 401：API Key 不正确或已失效')
  }
  return new Error(`模型接口返回 HTTP ${response.status}${detail ? `：${detail}` : ''}`)
}

function capabilityError(response, detail, capability) {
  if (!capability || ![400, 404, 415, 422].includes(response.status)) return null
  return new Error(
    `当前模型或接口不支持${capability}（HTTP ${response.status}）${detail ? `：${detail}` : ''}`,
  )
}

function imageDataUrl(image) {
  const value = String(image?.url || image || '').trim()
  if (!value.startsWith('data:image/') || !value.includes(';base64,')) {
    throw new Error('图片数据格式不正确，请重新选择图片')
  }
  return value
}

function isBigModelBase(base) {
  try {
    return new URL(base).hostname === 'open.bigmodel.cn'
  } catch {
    return false
  }
}

function providerImageUrl(image, base, mode = 'default') {
  const dataUrl = imageDataUrl(image)
  if (mode === 'bare' || (mode === 'default' && isBigModelBase(base))) {
    return dataUrl.slice(dataUrl.indexOf(',') + 1)
  }
  return dataUrl
}

function chatContent(message, base = '', imageMode = 'default') {
  const text = String(message?.content || '').trim()
  const images = Array.isArray(message?.images) ? message.images.filter(Boolean) : []
  if (!images.length) return text
  return [
    { type: 'text', text: text || '请看看这张图片。' },
    ...images.map((image) => ({
      type: 'image_url',
      image_url: { url: providerImageUrl(image, base, imageMode) },
    })),
  ]
}

function cleanChatMessages(messages, base = '', imageMode = 'default') {
  return (Array.isArray(messages) ? messages : [])
    .slice(-40)
    .map((message) => {
      const role = message?.role === 'assistant' ? 'assistant' : 'user'
      const content = chatContent(message, base, imageMode)
      if (Array.isArray(content)) {
        const textPart = content.find((part) => part.type === 'text')
        if (textPart) {
          textPart.text = Array.from(textPart.text || '').slice(0, 24000).join('')
        }
      } else if (content) {
        return {
          role,
          content: Array.from(content).slice(0, role === 'user' ? 24000 : 8000).join(''),
          hasImages: false,
        }
      }
      return {
        role,
        content,
        hasImages: role === 'user' && Array.isArray(message?.images) && message.images.length > 0,
      }
    })
    .filter((message) => (
      message.hasImages
      || (typeof message.content === 'string' && message.content.trim())
      || (Array.isArray(message.content) && message.content.length)
    ))
    .map(({ hasImages, ...message }) => message)
}

function safeErrorDetail(response, data, key = '') {
  const raw = String(
    data?.error?.message
    || data?.message
    || data?.detail
    || '',
  ).trim()
  return (key ? raw.split(key).join('sk-****') : raw)
    .replace(/(sk|ak|key)[-_][A-Za-z0-9_.-]{6,}/gi, 'sk-****')
}

function configFingerprint(config) {
  const source = `${config.base}|${config.model}|${config.key}`
  let hash = 2166136261
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36)
}

function probeResult(vision, reason, fingerprint) {
  const result = {
    vision: Boolean(vision),
    reason,
    ...(reason === '暂时无法确认' ? { uncertain: true } : {}),
  }
  if (fingerprint) {
    visionProbeCache.set(fingerprint, {
      expiresAt: Date.now() + VISION_PROBE_TTL_MS,
      result,
    })
  }
  return result
}

async function responseErrorDetail(response) {
  try {
    const data = await response.json()
    return safeErrorDetail(response, data)
  } catch {
    return ''
  }
}

/**
 * 用真实的多模态请求确认当前配置能否看图。
 * vision=null 表示网络、CORS 或接口异常导致无法确认。
 */
export async function probeVision(config = readLlmConfig(), { signal } = {}) {
  let base
  try {
    base = validatedBase(config?.base)
  } catch {
    return { vision: null, reason: '暂时无法确认', uncertain: true }
  }
  const model = String(config?.model || DEFAULT_LLM_MODEL).trim()
  const key = String(config?.key || '').trim()
  if (!key) return { vision: null, reason: '未填写 Key', uncertain: true }

  const normalizedConfig = { base, model, key }
  const fingerprint = configFingerprint(normalizedConfig)
  const cached = visionProbeCache.get(fingerprint)
  if (cached && cached.expiresAt > Date.now()) return { ...cached.result }

  try {
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        stream: false,
        temperature: 0,
        max_tokens: 8,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: '这张图有几个像素宽？只回答数字' },
              {
                type: 'image_url',
                image_url: { url: VISION_TEST_IMAGE },
              },
            ],
          },
        ],
      }),
    })

    if (response.ok) return probeResult(true, '支持图片输入', fingerprint)
    if (response.status === 401 || response.status === 403) {
      return probeResult(false, 'Key 无效', fingerprint)
    }
    if ([400, 422].includes(response.status)) {
      const detail = await responseErrorDetail(response)
      if (/image|unsupported|not support|invalid|不支持|图片/i.test(detail)) {
        return probeResult(false, '当前模型不支持图片输入', fingerprint)
      }
    }
    return probeResult(null, '暂时无法确认', fingerprint)
  } catch (error) {
    if (error?.name === 'AbortError') throw error
    return probeResult(null, '暂时无法确认', fingerprint)
  }
}

export function unsupportedVisionMessage(model) {
  return (
    `当前模型 \`${model || DEFAULT_LLM_MODEL}\` 不支持看图。`
    + '可以换成「智谱 GLM-4V」这类视觉模型（设置里选一下），或者不附图直接提问。'
  )
}

/**
 * 首页「拾阶」聊天。图片以 OpenAI 兼容的多模态内容发送；联网时附加
 * DeepSeek 搜索工具。系统提示词末尾始终带危机干预条款。
 */
export async function chatWithAssistant(
  messages,
  { web = false, thinking = false, signal } = {},
) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('还没填模型密钥。去设置页填写一个支持聊天的模型 Key。')

  const base = validatedBase(config.base)
  const cleaned = cleanChatMessages(messages, base)
  if (!cleaned.length || cleaned.at(-1)?.role !== 'user') {
    throw new Error('先写一句话再发送')
  }
  const hasImages = Array.isArray(cleaned.at(-1)?.content)
  if (hasImages) {
    const capability = await probeVision(config, { signal })
    if (capability.vision === false && capability.reason === '当前模型不支持图片输入') {
      throw new Error(unsupportedVisionMessage(config.model))
    }
  }
  const payload = {
    model: config.model || DEFAULT_LLM_MODEL,
    stream: false,
    temperature: 0.65,
    messages: [
      {
        role: 'system',
        content: withMobileSafety(CHAT_ASSISTANT_SYSTEM_PROMPT),
      },
      ...cleaned,
    ],
  }
  applyThinking(payload, thinking)
  applyWeb(payload, web)

  let response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify(payload),
  })

  if (
    hasImages
    && isBigModelBase(base)
    && [400, 415, 422].includes(response.status)
  ) {
    payload.messages = [
      payload.messages[0],
      ...cleanChatMessages(messages, base, 'data'),
    ]
    response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify(payload),
    })
  }

  if (!response.ok) {
    let data = null
    try {
      data = await response.json()
    } catch {
      // 非 JSON 错误体只保留 HTTP 状态和明确中文原因。
    }
    const detail = safeErrorDetail(response, data, config.key)
    const capability = [
      hasImages ? '看图' : '',
      web ? '联网' : '',
      thinking ? '深度思考' : '',
    ].filter(Boolean).join('和')
    const unsupported = capabilityError(response, detail, capability)
    if (unsupported) throw unsupported
    if (response.status === 401) {
      throw new Error('AI Key 无效或已失效，请到设置页重新填写')
    }
    if (response.status === 429) {
      throw new Error('模型调用太频繁或额度不足，请稍后再试')
    }
    throw new Error(`聊天暂时没连上（HTTP ${response.status}）${detail ? `：${detail}` : ''}`)
  }

  let data
  try {
    data = await response.json()
  } catch {
    throw new Error('模型接口返回了无法解析的响应')
  }
  const content = data?.choices?.[0]?.message?.content
  if (!String(content || '').trim()) throw new Error('模型没有返回内容，请再发一次')
  return String(content).trim()
}

export async function explainQuestion(
  question,
  modeKey,
  signal,
  thinking = false,
  web = false,
) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('还没填模型密钥')

  const mode =
    EXPLAIN_MODES.find((item) => item.key === modeKey) || EXPLAIN_MODES[0]
  const base = validatedBase(config.base)
  const payload = {
    model: config.model || DEFAULT_LLM_MODEL,
    stream: false,
    temperature: 0.25,
    messages: [
      {
        role: 'system',
        content: withMobileSafety(
          '你是考研数学辅导老师。只围绕当前题目回答，使用中文。' +
            '所有数学公式必须用 LaTeX 的 $...$ 或 $$...$$ 包裹，保留变量和上下标。' +
            '不要输出代码块或 Markdown 表格。' +
            '参考解析只用于校验，不要机械照抄。',
        ),
      },
      {
        role: 'user',
        content: `${mode.prompt}\n\n${questionContext(question)}`,
      },
    ],
  }
  applyThinking(payload, thinking)
  applyWeb(payload, web)
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    throw await chatRequestError(response, thinking ? '深度思考' : '')
  }

  const data = await response.json()
  const content = data?.choices?.[0]?.message?.content
  if (!String(content || '').trim()) {
    throw new Error('模型没有返回讲解内容')
  }
  return String(content).trim()
}

export async function followupQuestion(
  question,
  history,
  userText,
  signal,
  thinking = false,
  web = false,
) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('还没填模型密钥')
  const questionText = String(userText || '').trim()
  if (!questionText) throw new Error('请先输入追问内容')

  const base = validatedBase(config.base)
  const payload = {
    model: config.model || DEFAULT_LLM_MODEL,
    stream: false,
    temperature: 0.25,
    messages: [
      {
        role: 'system',
        content: withMobileSafety(
            '你是考研数学助教。默认只讲当前这道题；只有用户明确而强烈地要求换话题时，' +
            '才按通用对话准则接住。使用中文，回答简洁。' +
            '所有数学公式必须用 LaTeX 的 $...$ 或 $$...$$ 包裹。' +
            '标准答案和参考解析只用于校验，不要机械照抄。\n\n' +
            `当前题目与参考资料：\n${questionContext(question)}`,
        ),
      },
      ...recentHistory(history),
      { role: 'user', content: questionText },
    ],
  }
  applyThinking(payload, thinking)
  applyWeb(payload, web)
  const response = await fetch(`${base}/chat/completions`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${config.key}`,
    },
    body: JSON.stringify(payload),
  })

  if (!response.ok) {
    throw await chatRequestError(response, thinking ? '深度思考' : '')
  }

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
  thinking = false,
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
    const payload = {
      model: config.model || DEFAULT_LLM_MODEL,
      stream: false,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: withMobileSafety(systemPrompt) },
        { role: 'user', content: userPrompt },
      ],
    }
    applyThinking(payload, thinking)
    const response = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${config.key}`,
      },
      body: JSON.stringify(payload),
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

function examQuestionMinutes(candidate) {
  const base = {
    single: 2,
    judge: 2,
    truefalse: 2,
    blank: 3,
    calc: 6,
    proof: 8,
  }[String(candidate?.type || 'calc')] || 6
  const level = Math.max(0, Math.min(5, Number(candidate?.level) || 0))
  return Math.max(1, Math.min(25, base + level))
}

function examBudgetText(minutes) {
  const total = Math.max(0, Number.parseInt(minutes, 10) || 0)
  if (total >= 60) {
    const hours = Math.floor(total / 60)
    const rest = total % 60
    return `${hours} 小时${rest ? ` ${rest} 分钟` : ''}`
  }
  return `${total} 分钟`
}

function parseModelJson(content) {
  const text = String(content || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '')
  try {
    return JSON.parse(text)
  } catch {
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start >= 0 && end > start) return JSON.parse(text.slice(start, end + 1))
    throw new Error('模型没有返回可解析的组卷 JSON')
  }
}

function requestTimeBudget(request) {
  const value = String(request || '')
  const minutes = value.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min(?:ute)?s?)/i)
  if (minutes) return Math.max(0, Math.min(1440, Math.round(Number(minutes[1]))))
  const hours = value.match(/(\d+(?:\.\d+)?)\s*(?:小时|h(?:ou)?rs?)/i)
  if (hours) return Math.max(0, Math.min(1440, Math.round(Number(hours[1]) * 60)))
  return null
}

/**
 * Compose an exam paper from locally held year-tagged questions. The model
 * parses the request, picks and explains candidates; a deterministic pass then
 * enforces the time budget so the displayed count always matches the estimate.
 */
export async function composeExamPaper(
  request,
  timeBudgetMinutes,
  candidates,
  signal,
) {
  const config = readLlmConfig()
  if (!config.key) throw new Error('请先在设置里配置 AI Key，再让 AI 组卷')

  const briefRequest = Array.from(String(request || '').trim()).slice(0, 1000).join('')
  if (!briefRequest) throw new Error('先写一句组卷要求')

  const byId = new Map()
  const candidateRows = []
  for (const candidate of Array.isArray(candidates) ? candidates.slice(0, 500) : []) {
    const id = String(candidate?.id || '').trim()
    if (!id || byId.has(id) || candidate?.exam_year === null || candidate?.exam_year === undefined) {
      continue
    }
    const row = {
      id,
      type: String(candidate.type || 'calc'),
      level: Math.max(0, Math.min(5, Number(candidate.level) || 0)),
      kp: String(candidate.kp || candidate.kp_main || ''),
      year: Number(candidate.exam_year) || null,
      exam_type: String(candidate.exam_type || ''),
      paper: String(candidate.exam_org || ''),
      estimated_minutes: examQuestionMinutes(candidate),
      stem: Array.from(String(candidate.stem || '')).slice(0, 72).join(''),
    }
    byId.set(id, { ...candidate, ...row })
    candidateRows.push(row)
  }
  if (!candidateRows.length) {
    throw new Error('题库里没有符合条件且有年份标注的真题')
  }

  const suppliedBudget = timeBudgetMinutes === null ||
    timeBudgetMinutes === undefined ||
    String(timeBudgetMinutes).trim() === ''
    ? null
    : Math.max(0, Math.min(1440, Number(timeBudgetMinutes) || 0))
  const requestBudget = requestTimeBudget(briefRequest)
  const budgetHint = suppliedBudget ?? requestBudget

  const systemPrompt = [
    MATH_ASSISTANT_SYSTEM_PROMPT,
    '你是高数组卷助手。只输出严格 JSON 对象，不要 Markdown 或额外文字。',
    '所有 picked.id 必须来自候选列表；不要杜撰题目。',
  ].join('\n')
  const userPrompt = [
    `用户原话：${briefRequest}`,
    budgetHint === null
      ? '时间预算：用户未指定。'
      : `时间预算：${budgetHint} 分钟。必须按用户要求尽量挑满题数，不要因预算主动少挑；系统会在选题后按预计耗时减题。`,
    '先解析硬条件：年份、来源（考研/竞赛及卷别）、题型、数量、从易到难或从难到易。',
    '候选（只能从这些 id 里挑）：',
    JSON.stringify(candidateRows),
    '输出 JSON 结构：',
    '{"criteria":{"years":[],"sources":[],"types":[],"difficulty_order":"easy_to_hard|hard_to_easy|as_requested","requested_count":20,"time_budget_minutes":null,"summary":"..."},"reasoning":"为什么这样选、按什么顺序排","picked":[{"id":"候选id","why":"具体理由，25字内"}]}',
    'picked 的顺序就是做题顺序。候选足够时尽量挑满 requested_count，最多 60 道。',
  ].join('\n\n')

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
        { role: 'system', content: withMobileSafety(systemPrompt) },
        { role: 'user', content: userPrompt },
      ],
    }),
  })
  if (!response.ok) throw await chatRequestError(response)
  const data = await response.json()
  const parsed = parseModelJson(data?.choices?.[0]?.message?.content)
  if (!Array.isArray(parsed?.picked)) throw new Error('模型返回缺少 picked 数组')

  const rawCriteria = parsed.criteria && typeof parsed.criteria === 'object'
    ? parsed.criteria
    : {}
  const requestedMatch = briefRequest.match(/(\d+)\s*(?:道|题)/)
  const requestedCount = Math.max(
    1,
    Math.min(
      60,
      Number.parseInt(rawCriteria.requested_count, 10) ||
        Number.parseInt(requestedMatch?.[1], 10) ||
        20,
    ),
  )
  const parsedBudget = rawCriteria.time_budget_minutes === null ||
    rawCriteria.time_budget_minutes === undefined ||
    rawCriteria.time_budget_minutes === ''
    ? null
    : Math.max(0, Math.min(1440, Number(rawCriteria.time_budget_minutes) || 0))
  const budget = suppliedBudget ?? requestBudget ?? parsedBudget
  const criteria = {
    years: Array.isArray(rawCriteria.years)
      ? rawCriteria.years.map((year) => Number(year)).filter(Number.isFinite)
      : [],
    sources: Array.isArray(rawCriteria.sources)
      ? rawCriteria.sources.map(String).filter(Boolean)
      : [],
    types: Array.isArray(rawCriteria.types)
      ? rawCriteria.types.map(String).filter(Boolean)
      : [],
    difficulty_order: ['easy_to_hard', 'hard_to_easy', 'as_requested'].includes(
      rawCriteria.difficulty_order,
    )
      ? rawCriteria.difficulty_order
      : 'as_requested',
    requested_count: requestedCount,
    time_budget_minutes: budget,
    summary: Array.from(String(rawCriteria.summary || '')).slice(0, 240).join(''),
    raw_request: briefRequest,
  }

  const picked = []
  const seen = new Set()
  for (const entry of parsed.picked) {
    const id = String(entry?.id || '').trim()
    const source = byId.get(id)
    if (!source || seen.has(id)) continue
    seen.add(id)
    picked.push({
      ...source,
      estimated_minutes: examQuestionMinutes(source),
      why: Array.from(String(entry?.why || '')).slice(0, 100).join(''),
    })
    if (picked.length >= requestedCount) break
  }
  if (!picked.length) {
    throw new Error('模型没有从符合条件真题中选出可用题目，请换个说法再试')
  }

  if (criteria.difficulty_order === 'easy_to_hard') {
    picked.sort((left, right) =>
      left.level - right.level || String(left.id).localeCompare(String(right.id)))
  } else if (criteria.difficulty_order === 'hard_to_easy') {
    picked.sort((left, right) =>
      right.level - left.level || String(left.id).localeCompare(String(right.id)))
  }

  const fullMinutes = picked.reduce((sum, item) => sum + item.estimated_minutes, 0)
  let kept = picked
  let reductionMessage = ''
  if (budget !== null) {
    let remaining = Math.max(0, Number(budget) || 0)
    kept = []
    for (const item of picked) {
      if (item.estimated_minutes > remaining) break
      kept.push(item)
      remaining -= item.estimated_minutes
    }
    if (kept.length < picked.length) {
      const total = kept.reduce((sum, item) => sum + item.estimated_minutes, 0)
      reductionMessage =
        `为控制在 ${examBudgetText(budget)}内，已从 ${picked.length} 道减到 ` +
        `${kept.length} 道；预计用时 ${total} 分钟。`
    }
  }

  const totalMinutes = kept.reduce((sum, item) => sum + item.estimated_minutes, 0)
  const reasoning = Array.from(String(parsed.reasoning || '')).slice(0, 1200).join('') ||
    '模型按用户给出的年份、来源、题型与难度顺序从真题候选中选题。'
  return {
    mode: 'ai',
    fallback: false,
    criteria,
    items: kept,
    requested_count: requestedCount,
    original_count: picked.length,
    selected_count: kept.length,
    full_estimated_minutes: fullMinutes,
    total_estimated_minutes: totalMinutes,
    reduction_message: reductionMessage,
    reduced: Boolean(reductionMessage),
    difficulty_sequence: kept.map((item) => Number(item.level) || 0),
    selection_reason: reasoning,
    model_calls: 1,
  }
}
