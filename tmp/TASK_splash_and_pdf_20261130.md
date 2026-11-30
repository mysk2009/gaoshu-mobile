# 任务：手机端两件事（启动动画 + 导出 PDF 假提示）

项目：`D:/_scratch/gaoshu-mobile`

## 一、APK 启动空白期加动画

现象：APK 打开后有一段空白（WebView 加载 JS 到 React 挂载之间），界面上什么都没有。

要做：在 `index.html` 的 `<div id="root"></div>` **里面**放一段内联的启动动画
（纯 HTML + 内联 CSS + 内联 SVG，不引外部资源、不引字体、不用 JS）：

1. 画面上居中显示应用那个 `∫` 记号（顶栏 logo 同款：深青色圆角方块 + 白色 ∫ 笔画），
   用 SVG `stroke-dasharray` + `stroke-dashoffset` 做**描边动画**，约 1.2 秒画完，然后保持。
2. 下方一行很小的灰字「正在加载…」。
3. 背景用页面主背景色，不要白闪。
4. React 挂载时（`main.jsx` 里 `createRoot(...).render(...)`）这块内容会被自动替换掉——
   请确认这一点成立：**不要**在 main.jsx 里手动 remove 它，也不要额外加 JS 定时器。
   如果 React 挂载后它会残留，才允许在 render 之后清理一次。
5. 动画必须只影响 APK/WebView 打开时的空窗期；网页端因为加载快，它一闪而过即可，不需要特殊处理。

## 二、导出 PDF 在 APK 里是假提示

现象（用户原话）：「导出 PDF，为什么有这个提示？根本就导不出来，太可怕了」。
截图里显示 toast：「已打开系统打印，请选择"存储为 PDF"」，但 APK 内什么都没发生。

根因：`src/components/ExportDialog.jsx` 第 33–36 行调用 `window.print()`，
而 Android WebView **不支持** `window.print()`，所以只会弹一句提示，实际没有任何动作。

要做：区分环境，别在 APK 里假装能导出。

1. 新增一个环境判断（例如 `src/lib/platform.js`），判断是否运行在 WebView 壳里：
   UA 含 `wv` 或 `; wv)` ，或 `window.AndroidBridge` / `window.ReactNativeWebView` 存在。
   写成一个小函数 `isWebView()`，不要散落魔法字符串。
2. `ExportDialog.jsx`：
   - 在 WebView 里，**不要**调用 `window.print()`，也**不要**弹那句假提示。
   - 改为明确告知：这个功能在 App 内不可用，要用的话请用手机浏览器打开网页版。
     文案要平实，例如：「App 内不支持导出 PDF，用手机浏览器打开同一网址即可导出。」
   - 网页端行为保持不变（照旧 `window.print()` + 现有提示）。
3. 入口层面（用户要求「要么能用，要么别显示」）：
   - `src/pages/Bank.jsx` 第 720 行附近那个「导出选中（N）」按钮：在 WebView 里**不渲染**。
   - `src/components/PracticeListPage.jsx` 第 292 行附近那段「分享 → 打印 → 存储为 PDF」的说明：
     在 WebView 里**不渲染**。
   - 网页端全部保持原样。

## 禁区

- 不改任何题库/作答/账号/同步逻辑。
- 不改后端、不改 APK 壳本身（没有壳源码，不要去找）。
- 不改导出内容生成逻辑（`ExportDialog` 里生成打印 HTML 那部分不动）。
- 不改桌面端仓库。

## 交付

1. 报出改了哪些文件、每个文件改了什么（一行一句）。
2. 说明 `isWebView()` 的判断依据，以及网页端行为为何不受影响。
3. 报 `git diff --stat`。
4. 不构建、不部署、不 commit。
