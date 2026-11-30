# 任务：运营页的「教师账号」改成管理云端教师

## 需求（用户原话）
「老师只做账号上的上云，也就是说，我可以在云上指定哪些是老师。」

现在的问题是：手机端运营页里的「新建教师账号」还是本地的，建出来的号只在当前这台手机上有效。
管理员要在界面上真正**管理云端教师**：看到列表、建号、停用。不能靠别人调接口。

## 云端接口（已上线实测通过，参数照抄）

云端地址沿用现有同步设置里的地址，默认 `https://gaoshu-cloud.onrender.com`。
管理员口令放在请求头 `X-Admin-Secret`。CORS 已实测 `allow-origin: *`，前端可直接调用。

**列表**
```
GET /api/admin/teacher-accounts
X-Admin-Secret: <口令>
200 -> {"ok":true,"teachers":[{"id":3,"nickname":"云端王老师","enabled":true,"created_at":"2026-11-29T11:06:10"}]}
401 -> {"detail":"管理员口令不正确"}
503 -> {"detail":"管理员接口未配置 CLOUD_ADMIN_SECRET，已拒绝访问"}
```

**建号**
```
POST /api/admin/teacher-accounts
X-Admin-Secret: <口令>
{"nickname":"王老师","password":"至少8位"}
201 -> {"ok":true,"teacher":{"id":4,"nickname":"王老师","enabled":true,"created_at":"..."}}
409 -> {"detail":"昵称已存在"}
```

**停用**
```
POST /api/admin/teacher-accounts/{id}/disable
X-Admin-Secret: <口令>
200 -> {"ok":true,"changed":true,"teacher":{"id":4,"nickname":"王老师","enabled":false,...}}
```

## 要求
1. 运营页的教师账号管理改成面向云端：
   - 一个管理员口令输入框（输一次后保存在本地，之后不用反复输；错了要明确提示「管理员口令不正确」）
   - 教师列表：昵称、是否启用、创建时间
   - 新建教师：昵称 + 密码
   - 停用教师：点一下即停用，停用后该老师立刻登不进
2. 学生和老师在这个页面上的可见性不变（还是只有管理员进得来）。
3. 本机已有的老教师账号不受影响，仍然能用本机优先登录。

## 复现材料
- `src/pages/AdminUsers.jsx`（账号管理页，现在有本地的「设为教师」表单）
- `src/pages/AdminTeacherNew.jsx`（新建教师账号页，现在调本地）
- `src/lib/api.js`（现有请求封装，第 96–107 行全部走 localRequest）
- `src/lib/teacherCloud.js`（上一轮新增的云端请求工具，有超时/离线/错误透传，可复用思路）
- `src/lib/store.js`（本地存储）

## 允许改动的文件
- `src/pages/AdminUsers.jsx`
- `src/pages/AdminTeacherNew.jsx`
- `src/lib/api.js`
- `src/lib/store.js`
- 可新增一个文件（例如 `src/lib/teacherAdmin.js`）

## 绝对禁止
- 不许启动 dev server、不许开浏览器、不许 computer-use、不许模拟点击键盘
- 不许 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许改登录逻辑（`src/lib/api.js` 里的 `login` 函数）和 `src/components/AdminGate.jsx`
- 不许改云端任何代码
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch

## 交付
- 贴 `git diff --stat` 原文
- 说明管理员口令存在哪、失效后怎么提示
- 贴自测原始输出（列表成功、建号成功、重复建号、口令错误、停用后再登录被拒）
