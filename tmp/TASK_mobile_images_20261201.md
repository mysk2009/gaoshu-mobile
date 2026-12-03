# 任务：手机端配图全链路（seed 带 images + 图片文件 + 卡片渲染）

项目：`D:/_scratch/gaoshu-mobile`
回滚点：`v-mobile-before-images-20261201`（已打）

## 事实（已实测）

```
seed-questions.json   1520 道，其中带 images 字段的：0 道
                      现有字段：id/stem/options/answer/solution/type/level/chapter/kp/source/tags
public/images/        目录不存在，一个图片文件都没有
桌面库带图题          77 道，共需 93 个图片文件
本机图库              D:/gaoshu-recommender/data/images/ 有 112 张，93/93 全覆盖
```

也就是说手机端从 342 道升级到 1520 道那次，只导了文字字段，**图片整条链路从来没做过**。

## 要做的（三样，缺一不可）

### 1. 图片文件进前端产物

把 `D:/gaoshu-recommender/data/images/` 里**被题库实际引用到的文件**复制到 `public/images/`。

- 不要无脑全拷 112 张：只拷题库 `images` 列里出现过的（约 93 个）。
- 复制来源：先用 Python 从桌面库 `questions.db` 读出 `images` 列，得到文件名清单，再挑文件。
- 文件名保持原样（题库里存的就是文件名）。
- 这条也要写进构建流程说明里（以后加图怎么办），但**不要**让手机端构建依赖桌面仓库路径——
  这次先静态放好，交付里说明"以后加图需要把文件放进 `public/images/`"。

### 2. seed 生成脚本要带 images（并且可复跑）

现在没有生成脚本，seed 是手工导的。要求：

写一个可复跑的脚本 `scripts/export_seed.py`（放手机端仓库里），做到：

- 从桌面库 `questions.db` 读可见题（`proof_state='rendered'` 且 `deleted_at is null`）；
- 输出字段：`id/stem/options/answer/solution/type/level/chapter/kp/source/tags/images`；
- `images` 用**数组**（如 `["gs1-1_q3_fig1.png"]`），没有图就是 `[]`；
- `chapter` 仍按 `data/knowledge_points.json` 的章节树解析（与现有 seed 一致）；
- 同时更新 `public/seed-version.json`（`version` 用日期+序号，`count`= 题数，`sha256` = seed 文件的 sha256）；
- 脚本要能直接跑出**与现有 1520 道一致**的结果（除新增 images 字段外，其它字段逐题一致）。

**验证要求**：跑一遍后，报告题数、带图题数、以及随机 3 道题的完整 JSON 对比（改造前后）。

### 3. 前端要能显示图片

先查现有代码里有没有图片渲染：

- 题库列表卡片（`src/components/QuestionCard.jsx`）
- 做题页（`src/pages/Practice.jsx`）
- 折叠题预览（`src/pages/Settings.jsx` 里的「我折叠的题」）

如果都没有，就加一个统一的图片组件（如 `src/components/QuestionImages.jsx`），要求：

- 支持一题多图（数组）；
- 没有图时不渲染任何东西（不留空白）；
- 图片加载失败时显示一行淡灰小字「配图加载失败」，不要显示破图标；
- 宽度自适应容器（手机上不横向溢出），点击可以放大查看（简单的全屏遮罩即可，不接第三方库）；
- 公式类题目图片通常较宽，要保证在 320px 宽屏幕上不溢出。

在这三处都接上（题库卡片显示缩略图、做题页显示大图、折叠预览显示小缩略图）。

### 4. 验收（必须给证据）

用真实浏览器（Chrome，视口 390×844）：

1. 找一道**带图题**（从桌面库查一个真实题号），进做题页 → 报告：图片是否渲染、请求到的 HTTP 状态与字节数。
2. 同一道题在题库列表里 → 报告：缩略图是否显示、是否溢出（贴 `scrollWidth` vs `clientWidth`）。
3. 找一道**不带图题** → 报告：页面上没有多余空白、没有破图占位。
4. 折叠一道带图题 → 设置页「我折叠的题」里是否显示缩略图。
5. 报告 `public/images/` 里实际文件数，以及 `seed-questions.json` 里带图题数（应为 77）。
6. 320×568 视口再测一次，确认不横向滚动。

## 禁区

- 不改 Service Worker、不改壳、不改桌面端仓库。
- 不改推荐/判分/档案逻辑。
- 不清 IndexedDB。
- **不构建、不部署、不 commit**（构建部署由主控做）。
- 不动 `public/seed-questions.json` 之外的数据文件。

## 交付

1. `public/images/` 文件数与总大小。
2. `scripts/export_seed.py` 全文 + 跑出来的题数/带图题数。
3. 新图片组件的代码 + 三处接入点。
4. 上面六条验收证据（含 HTTP 状态、字节数、scrollWidth 对比）。
5. `git diff --stat`。
6. 不构建、不部署、不 commit。
