# 任务：手机端档案页永远空（作答记录有，但档案读不到）

项目：`D:/_scratch/gaoshu-mobile`
回滚点：`v-mobile-before-compact-20261130`

## 用户现象（真实反馈）

1. 在手机上做了很多题，**题库列表能正确显示这道题"做过/没做过"** → 说明作答记录（attempts）确实写进 IndexedDB 了。
2. 但**个人档案页一直是空的**，两处空状态都在显示：
   - 「还没有掌握度：做一套诊断卷就有了。」
   - 「还没有作答记录。完成练习后，这里会按 L0–L5 显示各难度正确率。」
3. 用户说做完诊断卷也一样，永远不给生成档案。

## 已知线索（我已排查的部分）

`src/lib/recommend.js` 的 `profile(userId)`（约 312 行）是档案数据的唯一来源：

```js
const [questions, attempts] = await Promise.all([
  allQuestions(),
  localDataSource.attemptsOf(userId, ALL_ATTEMPTS),
])
const questionMap = new Map(questions.map(q => [q.id, q]))
const visibleAttempts = attempts.filter(a => questionMap.has(a.question_id))  // ← 高度可疑
```

疑点：
- 写入时字段是 `questionId`（`localApi.js:1098` 的 `addAttempt`），读取靠 `normalizeAttempt`
  转成 `question_id`（`recommend.js:107`）。转换看起来对，但要真机验证。
- **题号类型可能不一致**：题库列表卡片上显示的是 `#2564` 这种短码，如果做题页面传入的 id
  与题库里的 `id`（`GS1-07-2564`）不是同一个值（一个是数字、一个是字符串，或一个是短码），
  `questionMap.has()` 就会全部 false → `topics` 和 `by_level` 全空。
- `attemptsOf(userId)` 里 **userId 完全没被使用**（收了参数但不按用户过滤），也要一并核对是否符合预期。

## 你要做的

### 1. 先用真实浏览器把事实查出来（不要只看代码猜）

用浏览器打开手机端，真实做题 3 道（对 2 错 1，错的选一个错因），然后：

- 读出 IndexedDB 里 `attempts` 表的**前 3 条完整记录**（原样打印，特别是 `questionId` / `question_id` 的
  真实值、类型）；
- 读出题库里对应题目的 `id` 真实值、类型；
- 打印 `questionMap.has(attempt.question_id)` 的结果；
- 打印 `profile()` 返回的 `topics.length`、`by_level` 里 `done` 的合计。

**把这几组真实值贴出来**，明确指出断在哪一行、为什么断。

### 2. 修到档案正常显示

修完之后，同一套操作（做 3 道题）必须得到：

- 档案页「各知识点掌握度」出现至少 1 个知识点，掌握度不是 `—`；
- 档案页「各难度正确率」出现作答数据（对应难度显示共 N 题、答对率）；
- 题库列表原本的「做过/没做过」标记**不能因为这次修改而失效**；
- 错题本、收藏、掌握度等其他依赖 attempts 的功能不能坏。

### 3. 兼容历史数据

用户设备上已经存在旧格式的作答记录，修复必须**同时兼容旧记录**（不要要求用户清空数据重来）。

### 4. 顺带确认一件事实并回报（不要改，只回答）

`profile()` 里那两条空状态提示，是不是只要 `topics` 为空就会显示？
如果修复后仍然可能因为真实没数据而显示，提示文案是否准确（例如用户做了题却说"做一套诊断卷"）？
**只回报结论，不要改文案**（文案要用户确认）。

## 禁区

- 不清空任何用户数据。
- 不改推荐算法、不做题/判分逻辑、不改 AI 面板。
- 不改桌面端仓库。
- 不构建、不部署、不 commit。

## 交付

1. 上面第 1 步要求的真实值（attempts 记录原文、题库 id、has() 结果、topics/by_level 数量）。
2. 断点定位：具体哪个文件哪一行、为什么。
3. 修法 + `git diff` + `git diff --stat`。
4. 修完后的实测数字（3 道题 → 档案里的知识点数、难度行数、答对率）。
5. 不构建、不部署、不 commit。
