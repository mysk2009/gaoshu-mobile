# 任务：一次做完两件事（不许分两次提交）

项目：`D:/_scratch/gaoshu-mobile`

## 背景：工作区已有上一轮未收尾的改动

上一轮有个 Codex 会话在改「档案页空」的问题，已经动了这两个文件、约 125 行，但**没有验证完就被中断了**：

```
src/lib/localApi.js    | 54 行改动
src/lib/recommend.js   | 130 行改动
```

**第一步先读懂这些已经存在的改动，判断它们对不对**：
- 如果方向正确，保留并补完；
- 如果方向错了或改坏了，说明错在哪，再改成对的。
不要推倒重来，也不要盲目叠加。

---

## 第一件事：档案页永远空（已有改动待收尾验证）

### 用户现象
- 手机端做了很多题，**题库列表能正确显示这道题"做过/没做过"** → attempts 确实写进 IndexedDB 了。
- **但个人档案页一直空**，两处空状态一直在显示：
  - 「还没有掌握度：做一套诊断卷就有了。」
  - 「还没有作答记录。完成练习后，这里会按 L0–L5 显示各难度正确率。」
- 做完诊断卷也一样。

### 关键代码路径
`src/lib/recommend.js` 的 `profile(userId)`（约 312 行）是档案数据的唯一来源：

```js
const [questions, attempts] = await Promise.all([
  allQuestions(),
  localDataSource.attemptsOf(userId, ALL_ATTEMPTS),
])
const questionMap = new Map(questions.map(q => [q.id, q]))
const visibleAttempts = attempts.filter(a => questionMap.has(a.question_id))
```

疑点：写入用 `questionId`（`localApi.js` 的 `addAttempt`），读取靠 `normalizeAttempt` 转 `question_id`；
若题号值/类型对不上，`questionMap.has()` 全 false → `topics`、`by_level` 全空。

### 必须做到
1. 用真实浏览器做 3 道题（对 2 错 1，错的选错因），把 IndexedDB `attempts` 的原始记录、
   题库对应题目的 `id`、`has()` 结果、`profile()` 返回的 `topics.length` 与 `by_level` 合计**全部打印出来**。
2. 指出断点具体在哪一行、为什么断。
3. 修到：做 3 道题后，档案页出现至少 1 个知识点、掌握度不是 `—`，并出现各难度正确率数据。
4. 兼容设备上已存在的旧格式记录（不能要求用户清数据重来）。
5. 不能弄坏题库列表的「做过/没做过」标记，不能弄坏错题本、收藏、掌握度。

---

## 第二件事：把桌面端的「AI 挑题」搬到手机端

### 事实
手机端现有推荐 `src/lib/recommend.js` 是纯公式（搜 `deepseek` / `chat/completions` / `llm` 结果为 0 次），没有模型参与。
手机端已有模型调用能力：`src/lib/llm.js` 的 `explainQuestion`，只允许 `https://api.deepseek.com`，Key 存本机。
桌面端是真 AI 挑题：算法给候选 → AI 从候选里挑 → 每题给一句「为什么挑它」。

### 必须做到
1. `src/lib/llm.js` 增加 `pickQuestions(candidates, profileSummary, want = 8, signal)`：
   - 送模型的只有档案摘要 + 候选简要（`id`/`kp`/`p_correct`/`tag`），**不要塞完整题干**。
   - 提示词要求：必须挑满 `want` 道，按补缺口优先，
     只输出 `{"picked":[{"id":"...","why":"一句话理由（20字内）"}]}`。
   - 硬校验：候选集外的 id 一律丢弃；重复只留第一个；超过 want 截断。
   - 无 Key → `{mode:'rules', fallback:true, code:'no_key', picked:[]}`，不抛错不弹窗。
   - 失败/非法 JSON → `{mode:'rules', fallback:true, code:'llm_error', picked:[]}`。
2. 接到生成练习单的流程里：算法先算候选（保留现有算法）→ 有 Key 就调 AI 挑 → 用 AI 结果建练习单；
   无 Key / 失败则完全按现在的算法顺序（用户不能因此用不了）。
3. 界面**逐题显示 AI 给的理由**（`why`，小字灰显），不能只写"AI 推荐"四个字。
4. 验收：
   - 配真 Key 生成一次，报告 `mode` 是否为 `ai`、挑了几道、前 3 道的 id 与 why、确认真的请求了 `api.deepseek.com`（不要贴 Key）。
   - 清空 Key 再生成一次，报告能正常出单、`mode` 是什么。
   - 断言「越界 id 数量 = 0」。

---

## 禁区

- 不清 IndexedDB、不删作答记录、不动账号/Key/设置。
- 不重写推荐算法（只加 AI 挑题这一层）。
- 不改做题/判分/导入逻辑，不改 Service Worker（刚改过）。
- 不改桌面端仓库。
- 不构建、不部署、不 commit。

## 交付

1. 对工作区已有 125 行改动的判断（对/错、保留还是改写）。
2. 档案问题的断点定位 + 修法 + 实测数字。
3. `pickQuestions` 提示词全文 + 接入点 + 界面显示方式 + 三组验收证据。
4. `git diff --stat`。
5. 不构建、不部署、不 commit。
