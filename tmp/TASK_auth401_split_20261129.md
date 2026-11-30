# 任务：管理员口令校验失败，不许把整站登录态清掉

## 现象（本地实测复现）
老师用云端教师账号登录后（`gs_user` 里有 teacher + token），进入 `/admin` 运营页，
**几十毫秒内登录态被清空**：顶栏从「云端王老师」变回「登录 / 注册」，
`localStorage` 里的 `gs_user` 消失，页面退回要求输管理员口令。

用户原话（手机端线上同款）：
「进去之后几秒就退出来了，又要你输管理员密码。」

## 根因位置（只读定位，改法你自己定）
`src/lib/api.js` 的 `authExpiredError()`：
任何 401 都会执行 `clearUser()` 并派发 `gs-auth-expired`，
而管理员口令校验（`/api/admin/queue` 这类带 `X-Admin-Token` 的请求）失败也走这条路径。

## 要求
1. **管理员口令类请求**（带 `X-Admin-Token` / `X-Admin-Secret` 的）返回 401：
   - 只提示「管理员口令不正确」这类信息
   - **绝对不许** `clearUser()`，不许派发 `gs-auth-expired`，不许跳登录页
2. **登录 token 失效**（`/api/auth/me`、带 `Authorization: Bearer` 的业务请求）返回 401：
   - 行为保持现状（清登录态 + 提示重新登录）
3. 云端教师 token（`teacher-account-v1|...` 前缀）失效时，按登录态失效处理（这条属于登录 token）。
4. 老师未解锁时进入 `/admin`，必须**稳稳停在运营页**，不会因为后台校验失败被踢出来。

## 复现材料
- `src/lib/api.js`（`authExpiredError` 约 93–107 行；`request` 约 110 行起）
- `src/lib/localApi.js`（本地请求实现，401 的产生处）
- `src/components/AdminGate.jsx`（管理员口令校验入口）
- `src/App.jsx`（`gs-auth-expired` 监听在约 786–800 行）

## 允许改动的文件
- `src/lib/api.js`
- `src/lib/localApi.js`
- `src/App.jsx`
- `src/components/AdminGate.jsx`

## 绝对禁止
- 不许启动 dev server、不许开浏览器、不许 computer-use、不许模拟点击键盘
- 不许 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许改云端代码、不许改登录接口的语义
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch

## 交付
- 贴 `git diff --stat` 原文
- 说明：哪一类请求 401 会清登录态，哪一类只提示口令错误（指出判断的具体代码位置）
- 贴自测原始输出：
  ① 管理员口令错误 → 不清 `gs_user`、不派发 `gs-auth-expired`
  ② 登录 token 失效 → 仍然清登录态
