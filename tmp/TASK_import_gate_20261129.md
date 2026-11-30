# 任务：手机端老师进「导入题目」不该再被管理员口令拦住

## 现象（用户原话）
点击导入题目需要输入管理员密钥。参照桌面端，老师拥有有限的管理员权限，导入题目是不需要管理员密码的。
手机上目前也没办法导入，但至少要能进去，并且点击拖入框时会显示提示语。

## 出现在哪里
- `src/App.jsx` 第 840 行：`<Route path="/admin/import" element={<AdminGate><AdminImport /></AdminGate>} />`
- `src/pages/AdminImport.jsx`

## 要求
1. 教师账号（role 为 teacher）打开 `/admin/import` 时不再被管理员口令拦住，能直接看到导入页。
2. 学生仍然进不去。
3. 在手机上点导入页里的拖入框 / 选择文件区域时，要出现提示语，说明手机暂不支持导入、请用电脑。
4. 其他运营页保持原样：`/admin`、`/admin/review`、`/admin/publish`、`/admin/token`、`/admin/teacher-new`
   仍然必须有管理员口令。

## 允许改动的文件
- `src/App.jsx`
- `src/pages/AdminImport.jsx`
- 可以新增一个 gate 组件文件（例如 `src/components/TeacherGate.jsx`）

## 绝对禁止
- 不许改 `src/components/AdminGate.jsx`
- 不许改 `src/lib/api.js` 里的鉴权逻辑
- 不许改云端任何接口
- 不许启动 dev server、不许打开浏览器、不许 computer-use、不许模拟点击或键盘
- 不许跑 `npm run build`（构建由 Hermes 负责）
- 不许 `git commit` / `git add` / `git tag`
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch
- 不许动 `src/lib/localdb.js`

## 交付
- 贴 `git diff --stat` 原文
- 说明「教师」和「学生」各自进入 `/admin/import` 时走的判定路径（指出具体文件与行号）
