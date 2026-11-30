# 任务：手机端运营页权限与桌面端对齐

## 现象（用户原话）
「和桌面端对齐。」

**桌面端**：老师本人可以直接进运营页里的大部分页面（导入题目、审核队列、改自己班的题），
只有「全局推题 / 更换管理员口令 / 新建教师账号」这类管理员专属操作才要求管理员口令，
或者直接告诉老师「这一页只有管理员能进」。

**手机端**：老师点「审核队列」等运营页仍然被要求输入管理员口令。上一轮只放开了「导入题目」一页。

## 复现材料

- 桌面端的实现（**只读参考，绝对不许改**）：
  `D:\gaoshu-recommender\web\src\components\AdminGate.jsx`
- 手机端现在要改的：
  - `D:\_scratch\gaoshu-mobile\src\components\AdminGate.jsx`
  - `D:\_scratch\gaoshu-mobile\src\App.jsx`
  - `D:\_scratch\gaoshu-mobile\src\components\TeacherGate.jsx`（上一轮新增的临时门，可删除或合并）

手机端现有运营路由（`src\App.jsx` 第 839–845 行）：

```
/admin             AdminGate           -> AdminUsers
/admin/import      TeacherGate         -> AdminImport
/admin/publish     AdminGate adminOnly -> AdminPublish
/admin/review      AdminGate           -> AdminReview
/admin/token       AdminGate adminOnly -> AdminToken
/admin/teacher-new AdminGate adminOnly -> AdminTeacherNew
/admin/question-new AdminGate          -> AdminQuestionNew
```

## 要求
1. 手机端运营页的准入规则与桌面端完全一致：老师能进哪些页、老师会被挡哪些页、被挡时看到什么，都要一样。
2. 管理员口令门本身照旧有效：学生、未登录账号进运营页仍然要口令。
3. 不要改任何页面内部的业务功能。

## 绝对禁止
- 不许改 `D:\gaoshu-recommender\` 下任何文件
- 不许启动 dev server、不许打开浏览器、不许 computer-use、不许模拟点击或键盘
- 不许跑 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch
- 不许动 `src/lib/api.js` 的鉴权和 `src/lib/localdb.js`

## 交付
- 贴 `git diff --stat` 原文
- 给一张表：教师 / 学生 / 未登录 三种身份，分别进上面 7 个运营路由，各自看到什么
