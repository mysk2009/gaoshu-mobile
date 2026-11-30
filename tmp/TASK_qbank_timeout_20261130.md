# 任务：手机端同步题库超时 6 秒太短，永远拉不到新题

项目：`D:/_scratch/gaoshu-mobile`
回滚点：`v-mobile-before-compact-20261130`

## 现象

云端题库已有 1520 道（数据库实测，桌面端同 1520 道，两边完全一致）。
但手机端点「同步」后仍然是 342 道，永远不变。

## 根因（已定位）

`src/lib/api.js:599`

```js
const QBANK_CLOUD_TIMEOUT = 6000;   // 6 秒
```

云端（Render + Neon 新加坡）实测响应 **20–30 秒**：

```
GET /api/qbank/global_seq      19.4 秒
POST /api/admin/qbank/publish  28.4 秒
```

6 秒必然超时 → `cloudQbankGlobalSeq` / `cloudQbankGlobalChanges` 的 catch 分支
返回 `{ seq: 0 }` / `{ items: [] }` → 同步逻辑认为「没有新改动」→ 题数永远停在 342。

## 要做的

1. `QBANK_CLOUD_TIMEOUT`：6000 → **60000**（60 秒）。
2. 在该常量上方加注释说明原因：云端数据库在境外（Neon 新加坡），单请求实测 20–30 秒。
3. 检查同步流程里是否还有别的地方用了更短的超时（`AbortController`、`setTimeout`、fetch 的 timeout 等），
   一并核对并报告；如果同步主链路还有 < 30 秒的超时，也要提到 60 秒。

## 验收（必须给数字）

用真实云端做一次同步链路验证（可以用 node 脚本或浏览器 console 直接调这两个函数）：

1. 调 `global_seq`，报告实际耗时和返回的 seq。
2. 调 `global_changes?since=0&limit=5`，报告实际耗时和返回条数。
3. 确认在 60 秒超时下能拿到数据（不是空数组）。

## 禁区

- 只改超时常量及其注释，以及同步链路上同类过短的超时。
- 不改同步逻辑、不改数据结构、不改 UI。
- 不改桌面端仓库。
- 不构建、不部署、不 commit。

## 交付

1. 贴 `git diff`。
2. 报 `git diff --stat`。
3. 上面要求的三项实测数字。
4. 不构建、不部署、不 commit。
