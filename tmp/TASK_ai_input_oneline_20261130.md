# 任务：AI 追问的输入框和「问」按钮压成一行

项目：`D:/_scratch/gaoshu-mobile`

## 位置（已定位）

`src/components/AiPanel.jsx` 第 235–247 行：

```jsx
<div style={{ display: "flex", gap: 8, marginTop: 16, flexWrap: "wrap", alignItems: "center" }}>
  <input
    className="input"
    style={{ flex: "1 1 220px", minWidth: 0, height: 42 }}
    ...
  />
  <button type="button" className="btn" style={!hasKey ? { opacity: 0.55 } : undefined}
    onClick={() => requireKey(askFollow)} disabled={hasKey && (busy || !ask.trim())}>
    {!hasKey && "🔒 "}问
  </button>
</div>
```

## 现象

手机上输入框和「问」按钮各占一行（输入框在上、按钮在下），看着很难受。

原因：容器 `flexWrap: "wrap"`，输入框 `flex: "1 1 220px"` 的基准宽度加上按钮，超过一行宽度就换行了。

## 要做的

改成**永远在一行**，输入框占满剩余宽度，按钮固定在右侧不压缩：

1. 容器：`flexWrap` 改为 `"nowrap"`（不要换行）。
2. 输入框：`flex: "1 1 auto"`（不要 220px 基准宽度），保留 `minWidth: 0`、`height: 42`。
3. 按钮：加 `flexShrink: 0`，确保按钮不被压扁；高度与输入框一致（42px）。
4. 窄屏（320px 宽）下也必须能一行放下：输入框可以很窄，但按钮完整可见、可点击。

其余一切不变：placeholder 文案、`onFocus` 要求配置 Key 的行为、`onKeyDown` 回车追问、disabled 条件、iOS 下字号（不要小于 16px 以免聚焦时页面放大）。

## 禁区

- 只改这一处的内联样式，不改任何逻辑、不改文案、不改其他元素。
- 不碰 `src/components/ExportDialog.jsx`、`index.html`、`src/main.jsx`。
- 不改后端、不改桌面端仓库。
- 只允许改 `src/components/AiPanel.jsx` 这一个文件。

## 交付

1. 贴 `git diff`（应只有这一段的样式变化）。
2. 说明在 320px 宽下为什么不会换行（关键属性各起什么作用）。
3. 不构建、不部署、不 commit。
