# 任务：重做启动动画（现在会闪一下、白屏跳变，太糙）

项目：`D:/_scratch/gaoshu-mobile`

## 现象（用户原话）

> 进去图标闪一闪，然后白屏一下就出来了，这也太垃圾了

具体：`index.html` 里那段 `∫` 描边动画画完就被 React 挂载直接替换掉，
中间没有过渡，背景还有一次白闪，看起来是「闪一下 → 白屏 → 内容」。

## 要做的

### 1. 启动层独立成一块固定覆盖层

在 `index.html` 的 `<div id="root"></div>` **外面**（兄弟节点）放一个启动层：

```html
<div id="boot-splash" aria-hidden="true"> ... </div>
```

要求：
- `position: fixed; inset: 0; z-index: 9999;`
- 背景色与页面主背景一致（取应用现在的浅色背景，**不要纯白**），避免白闪
- 居中放 `∫` 标记（顶栏 logo 同款：深青色圆角方块 + 白色 ∫ 笔画），SVG 描边动画 1.2 秒画完
- 下方一行小灰字「正在加载…」
- 加一句 `<style>` 内联样式即可，不引外部资源

### 2. React 挂载后淡出，而不是立刻删除

改 `src/main.jsx`：`createRoot(...).render(...)` 之后：

1. 用两次 `requestAnimationFrame` 等首屏渲染完成（或 `setTimeout` 约 350ms，你判断哪种更稳）；
2. 给 `#boot-splash` 加一个类（例如 `boot-splash--out`），用 CSS `transition: opacity 350ms ease` 把 `opacity` 过渡到 0；
3. 过渡结束后（`transitionend` 或 `setTimeout(400)`）再 `remove()` 掉这个节点；
4. 整个过程**不能**留下残留节点，也不能影响首屏交互。

### 3. 不许出现白闪

- 启动层背景色、`<body>` 背景色、应用根容器背景色三者要一致（或至少启动层盖住整屏且不透明）。
- 如果应用根容器挂载后有一小段背景是白的，把 `<body>` 的 `background-color` 在内联样式里先设成同一个颜色。

### 4. 保持简洁

不要加进度条、不要加文字广告、不要加多段动画。就是「logo 描边 → 短暂停留 → 淡出见内容」。

## 禁区

- 不改任何业务逻辑、页面、接口。
- 不改 `src/components/ExportDialog.jsx` 及导出相关文件（另一个任务正在改那块，不要碰）。
- 只允许改 `index.html` 和 `src/main.jsx`（如需，可加一条背景色到现有全局样式文件）。
- 不改后端、不改桌面端、不改 APK 壳工程。

## 交付

1. 说明淡出用的是 `requestAnimationFrame` 还是定时器，为什么这样选。
2. 说明如何保证不白闪（三个背景色分别是什么值）。
3. 报 `git diff --stat`。
4. 不构建、不部署、不 commit。
