# 任务：学生档案一键导出 / 导入（换设备用）

## 需求（用户原话）
「学生的话，你再加一个一键导出 JSON 档案的功能，他如果要换设备的话，就把复制粘贴好的 JSON 档案直接放进去，就可以完美地衔接上。」

学生账号不上云（身份和档案都在本机）。所以换手机 / 换电脑时，要能把档案自己搬过去。

## 要求
1. 档案页加一个「导出我的档案」按钮：
   - 生成一个 JSON 文件并让用户保存到本机（手机浏览器用下载/BLOB，电脑端同理）
   - 同时给一个「复制到剪贴板」的入口作为兜底（iOS 上下载文件不方便）
   - 导出的内容至少包含：账号本身、全部作答记录、掌握度、错题本、收藏本、练习原因记录、诊断记录（有就带）
2. 档案页（或设置页）加「导入档案」：
   - 支持粘贴 JSON 文本，也支持选择文件
   - 导入前显示摘要：这个档案属于哪个昵称、多少条作答、导出时间
   - 用户确认后才覆盖本机数据
   - 导入完成后提示「已恢复：N 条作答记录」，并让页面数据立刻刷新
3. 导出的文件要带版本号和导出时间，导入时校验版本，版本不对给出明确提示，不要静默失败。
4. 不要导出题库本身（题库是公共的，跟着 app 走）。

## 复现材料
- `src/pages/Profile.jsx`（档案页：掌握度、错题本、收藏本、练习记录都在这）
- `src/lib/localdb.js`（IndexedDB 四表：questions / attempts / mastery / meta）
- `src/lib/store.js`（本地存储：登录用户、设置）
- `src/pages/Settings.jsx`（设置页，可放导入入口）
- `src/pages/Bank.jsx`（收藏/错题的数据来源，只读参考）

## 允许改动的文件
- `src/pages/Profile.jsx`
- `src/pages/Settings.jsx`
- `src/lib/localdb.js`
- `src/lib/store.js`
- 可新增一个文件（例如 `src/lib/archive.js`）

## 绝对禁止
- 不许启动 dev server、不许开浏览器、不许 computer-use、不许模拟点击键盘
- 不许 `npm run build`（构建由 Hermes 负责）
- 不许 git commit / git add / git tag
- 不许改题库数据（questions 表只读不写）
- 不许改登录逻辑、不许改 `src/components/AdminGate.jsx`、不许动云端
- 不许读本任务书以外的任何 `TASK_*.md`、报告、patch

## 交付
- 贴 `git diff --stat` 原文
- 说明导出的 JSON 顶层字段有哪些
- 贴自测原始输出：导出后尝试清空数据 → 导入 → 条数一致、掌握度一致
