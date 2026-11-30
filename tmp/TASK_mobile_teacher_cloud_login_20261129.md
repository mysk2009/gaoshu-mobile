# 任务：手机端登录接云端教师账号

## 需求（用户原话）
「老师只做账号上的上云，我可以在云上指定哪些是老师。」
「学生的话，加一个一键导出 JSON 档案，换设备就把 JSON 放进去衔接上。」

老师在自己手机上登录时，如果云端有这个教师账号，登录后就应该是**教师身份**，不需要管理员口令。

## 已经上线并可用的云端接口（实测通过，参数照抄，不要改）

云端地址：`https://gaoshu-cloud.onrender.com`

**登录**
```
POST /api/teacher-accounts/login
Content-Type: application/json
{"nickname": "王老师", "password": "xxxx"}

200 -> {"ok":true,"token":"teacher-account-v1|1|2026-11-29T22:44:31|<签名>",
        "token_type":"Bearer","expires_at":"...","teacher":{"id":1,"nickname":"王老师","created_at":"..."}}
401 -> {"detail":"密码错误"}
403 -> {"detail":"账号已停用"}
```

**用凭证认身份**
```
GET /api/teacher-accounts/me
Authorization: Bearer <token>
200 -> {"ok":true,"teacher":{"id":1,"nickname":"王老师","created_at":"..."}}
401 -> {"detail":"请重新登录"}
```

CORS 已实测通过（`access-control-allow-origin: *`），前端可直接请求。

## 要求
1. 登录时**本机优先**：本机有这个昵称就走原来的本地登录，行为完全不变。
2. 本机没有再查云端教师账号：云端返回成功 → 登录成功，身份为教师（role=teacher）。
3. 云端返回 401/403 时，给用户明确提示（密码错误 / 账号已停用），不要显示成“昵称或密码不对”这种笼统话。
4. 登录成功后把教师凭证存在本地，**缓存 7 天**：断网期间仍认教师身份（只是发布/同步不可用）。
5. 学生自助注册的行为**一点都不变**（仍然注册为本地学生）。
6. 云端地址复用现有同步设置里的地址，默认 `https://gaoshu-cloud.onrender.com`，不要写死成不可改。

## 复现材料
- `src/pages/Login.jsx`（登录/注册页，第 24 行调 api.login / api.register）
- `src/lib/api.js`（第 96–107 行：所有请求都走 `localRequest`）
- `src/lib/localApi.js`（`loginLocalUser` / `createLocalUser` 在 665–790 行附近）
- `src/lib/store.js`（本地存储工具，同步设置也在这里）

## 允许改动的文件
- `src/pages/Login.jsx`
- `src/lib/api.js`
- `src/lib/localApi.js`
- `src/lib/store.js`
- 可新增一个文件（例如 `src/lib/teacherCloud.js`）

## 绝对禁止
- 不许启动 dev server、不许开浏览器、不许 computer-use、不许模拟点击键盘
- 不许 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许改 `src/components/AdminGate.jsx` 的权限规则
- 不许改学生注册逻辑的返回值或角色
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch

## 交付
- 贴 `git diff --stat` 原文
- 说明两条路径各走哪一步：① 本机有该昵称 ② 本机没有该昵称
- 贴自测原始输出（本机登录、云端教师登录成功、云端密码错误、断网时用缓存凭证）
