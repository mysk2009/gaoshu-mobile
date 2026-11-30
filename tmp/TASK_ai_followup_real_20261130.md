# 任务：手机端 AI「追问」是假的，接上真模型调用

项目：`D:/_scratch/gaoshu-mobile`

## 现象（用户实测，2026-11-30 晚）

做题页 AI 面板里，输入「为什么」点「问」，AI 回的是：

```
本地模式不调用在线模型。请展开题目解析查看已保存在 IndexedDB 的步骤。
```

用户已经配了 Key（界面写着「用你自己的 Key，费用自付；密钥不上传」），但仍然这句话。

## 根因（已定位）

`src/lib/localApi.js` 第 1197–1202 行：

```js
if (pathname === "/api/ai/followup") {
  return {
    text: "本地模式不调用在线模型。请展开题目解析查看已保存在 IndexedDB 的步骤。",
    fallback: false,
  };
}
```

这个分支**直接返回固定字符串，从不发请求**，所以追问永远不可能真调模型。

对比：讲题那条路（`explainQuestion`）在 `src/lib/llm.js` 里是**真的**调 DeepSeek 的，
`PracticePage.jsx` 已经在用它。也就是说项目本身有能力调模型，只是 followup 这条路没接上。

`src/lib/llm.js` 现有导出：
- `readLlmConfig()` / `saveLlmConfig()` / `clearLlmConfig()`
- `explainQuestion(question, modeKey, signal)`
- `DEFAULT_LLM_BASE = 'https://api.deepseek.com'`、`DEFAULT_LLM_MODEL = 'deepseek-chat'`

**没有** followup 相关函数。

## 要做的

### 1. 在 `src/lib/llm.js` 里新增追问能力

新增一个导出函数，例如：

```js
export async function followupQuestion(question, history, userText, signal)
```

要求：
- 沿用 `explainQuestion` 的调用方式与约束：同一套 base URL 校验（只允许 `https://api.deepseek.com`）、同一个模型常量、同一个 Key 读取方式、同样的错误处理风格。
- 请求体是标准的 chat completions：
  - system：说明角色（你是数学助教，只回答与这道题相关的问题；回答用中文，简洁；公式用 LaTeX 写在 `$...$` 里）
  - 附带这道题的题干、选项（若有）、标准答案、解析（作为上下文）
  - 再附带此前对话（`history`，形如 `[{role:'user'|'assistant', content}]`，最多保留最近 6 轮）
  - 最后是用户这次的问题 `userText`
- 支持 `signal`（AbortController）以便取消。
- 返回 `{ text }`，失败抛错（由调用方决定怎么提示）。

### 2. 接通 localApi 的 followup 分支

把 `localApi.js` 里那段固定字符串替换为真实调用：

- 先 `readLlmConfig()`；如果没有配置 Key，返回明确的提示（例如 `{ text: "", fallback: true, message: "还没有配置 API Key，去设置页填一个 DeepSeek Key 才能用 AI 追问。" }`）——**不要**再返回「本地模式不调用在线模型」这句话。
- 有 Key 就调 `followupQuestion(...)`，把结果包成 `{ text }` 返回。
- 网络/鉴权错误要把真实原因透出来（例如 401 就说 Key 不对），不要吞掉变成一句通用失败。

### 3. 顺手检查 explain 路径是否也被同样写死

同文件 `/api/ai/explain` 分支现在返回的是 `answerTextFromQuestion(question)`——这是"把题目解析原样吐出来"，不是模型生成。
如果前端讲题实际走的是 `llm.js` 的 `explainQuestion`，那这里就是一条死分支，保持不动即可；但如果用户点「思路/提示/全过程」实际会命中这个分支，那它同样是假的，要一并接成真调用。
**先确认实际调用链，再决定改不改，并在交付里说明你确认的结果。**

## 禁区

- 不改做题逻辑、判分、错因、紧凑化布局。
- 不把 Key 上传到任何服务器；Key 只在本机读取、只发给 `https://api.deepseek.com`。
- 不改桌面端仓库。
- 不构建、不部署、不 commit。

## 交付

1. 新增函数签名与关键请求体（不用贴完整代码，贴 system 提示词和消息组装方式）。
2. localApi 里 followup 分支改成什么样（贴改动后的片段）。
3. **明确回答**：用户点「思路 / 提示 / 全过程」时，实际走的是 `llm.js` 真调用，还是 `localApi` 那个假分支？给出行号证据。
4. 没有 Key 时用户会看到什么文案。
5. 贴 `git diff --stat`。
6. 不构建、不部署、不 commit。
