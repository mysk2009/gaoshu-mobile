# 任务：手机端导出改成真生成 PDF 文件（不靠 window.print）

项目：`D:/_scratch/gaoshu-mobile`

## 背景

- 上一单已把启动动画写进 `index.html`（`∫` 描边 + "正在加载…"）。**这部分已完成，不要动它。**
- 上一单把导出做成了"在 WebView 里隐藏入口"。**现在改为：真生成 PDF 文件，两个环境都能用。**
- 原因：APK 是 WebView 壳，`window.print()` 在壳里不存在；但这个壳带 `DownloadManager` + `DownloadListener`，
  **能接收网页触发的文件下载**。所以只要前端直接产出 PDF 文件并触发下载，APK 里就能存到手机。

## 要做的

### 1. 依赖

安装 `html2canvas` 和 `jspdf`（`npm i html2canvas jspdf`），用它们做"渲染成图片 → 拼成 PDF"。
不要用 jsPDF 的纯文本 API（中文字体和 KaTeX 公式都会坏）。

### 2. 改造 `src/components/ExportDialog.jsx`

现有的流程是：生成打印用 HTML（`printData`）→ `window.requestAnimationFrame` 里调 `window.print()`。

改为：

1. 保留生成打印 HTML 的那段逻辑（内容生成不动，题卷/答案卷/每页几道/留白/难度筛选都不变）。
2. 把生成的 HTML 渲染进一个**离屏容器**（`position: fixed; left: -99999px; top: 0`，宽度固定 A4 比例，
   例如 794px 宽，背景白、不要阴影），等公式渲染完（`requestAnimationFrame` 两次 + 100ms）后：
   - 用 `html2canvas` 按分页高度逐页截图（每页对应 A4 的像素高度，约 1123px @96dpi，`scale: 2` 提高清晰度）；
   - 每页图片用 `jsPDF` 的 `addImage` 铺满 A4（`a4`、`portrait`、单位 mm）；
   - 生成 `Blob` 并触发下载，文件名形如 `高数练习单_20261130_1432.pdf`。
3. 下载触发方式：`URL.createObjectURL(blob)` + 临时 `<a download>` 点击。
   这在网页端能直接下载，在 APK 壳里会走 `DownloadManager` 存到手机。
4. 成功后 toast：「已生成 PDF，请在手机的通知栏或“下载”里查看」；失败 toast 要说明原因（不要假装成功）。
5. 生成期间按钮显示进行中，禁止重复点击。

### 3. 恢复被隐藏的入口

上一单为了隐藏假入口改了这些地方，现在**全部恢复成正常显示**：

- `src/pages/Bank.jsx` 约 720 行的「导出选中（N）」按钮 → 恢复渲染（两个环境都显示）。
- `src/components/PracticeListPage.jsx` 约 292 行的说明文字 → 恢复渲染，文案改成符合新行为的话，
  例如「导出会把当前练习单生成一个 PDF 文件，存到手机的“下载”里」。
- `src/lib/platform.js` 的 `isWebView()` 可以保留（以后有用），但**不要再拿它来隐藏导出入口**。

## 禁区

- 不改 `index.html` 的启动动画（已完成）。
- 不改题库/作答/账号/同步逻辑。
- 不改后端、不改 APK 壳工程（`D:\_scratch\gaoshu-android` 一行都不碰）。
- 不改桌面端仓库。
- 导出内容的题目渲染逻辑（题号、难度标记、答案、留白行数）保持不变。

## 交付

1. 说明最终 PDF 是"图片式"（文字不可选），这是为保证中文与公式正确显示的取舍 —— 在报告里写清楚。
2. 报出新增依赖、改了哪些文件。
3. 报 `git diff --stat`。
4. 不构建、不部署、不 commit。
