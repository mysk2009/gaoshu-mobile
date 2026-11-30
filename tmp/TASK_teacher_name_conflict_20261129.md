# 任务：管理员「新建教师账号」撞上已注册昵称时，应该能一步改成教师

## 现象（用户原话）
「老子管理员想设置老师账号，结果它提示已经注册。结果我注册进去之后，显示老子是学生。」

完整经过：
1. 用户先在登录页自助注册了一个账号（昵称 A）。
2. 之后以管理员身份进「新建教师账号」，用同一个昵称 A 建号 → 提示「这个昵称已经注册」，卡死在这里，没有下一步。
3. 用户用昵称 A 登录 → 角色是学生，不是教师。
4. 用户进而认为「导入题目还要管理员口令」，因为学生角色本来就进不去。

现有代码里「账号管理」页有一个「设为教师」（把已注册学生账号改成教师）的功能，但用户在「新建教师账号」页撞名时
没有任何提示引导他到那里，等于这条路走不通。

## 复现材料
- `src/pages/AdminTeacherNew.jsx`（新建教师账号页）
- `src/pages/AdminUsers.jsx`（账号管理页，里面有「设为教师」）
- `src/lib/localApi.js`
  - `createLocalTeacher()` 大约在 705 行：昵称重复时 `throw new Error("这个昵称已经注册")`
  - `promoteLocalTeacher()` 大约在 736 行：把已存在账号改成 teacher
  - `createLocalUser()` 大约在 674 行：自助注册，角色固定 student

## 要求
1. 管理员在「新建教师账号」里填一个**已存在的学生昵称**时，不要只报「已经注册」就结束：
   要能直接把这个账号变成教师（一步完成），或者给出一个明确可点的入口完成这件事。
2. 做完之后，该昵称登录应显示教师身份，原有的学习记录不受影响。
3. 昵称不存在时，行为保持现在的「新建教师账号」不变。
4. 学生自助注册的行为不变（仍然注册为学生）。

## 允许改动的文件
- `src/pages/AdminTeacherNew.jsx`
- `src/pages/AdminUsers.jsx`
- `src/lib/localApi.js`（只限 `createLocalTeacher` / `promoteLocalTeacher` 相关部分）

## 绝对禁止
- 不许启动 dev server、不许打开浏览器、不许 computer-use、不许模拟点击或键盘
- 不许跑 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许改 `src/components/AdminGate.jsx` 的权限规则
- 不许改 `src/lib/api.js` 的鉴权
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch

## 交付
- 贴 `git diff --stat` 原文
- 说明「昵称已存在」和「昵称不存在」两种情况下，管理员点提交后分别发生什么
