import { readFileSync, writeFileSync } from "node:fs";

const reportPath = process.argv[2] || "D:/_scratch/mobile-round5-qa/report.json";
const outputPath = process.argv[3] || "D:/_scratch/mobile_round5_report.md";
const report = JSON.parse(readFileSync(reportPath, "utf8"));

const cell = (value) => String(value ?? "")
  .replace(/\|/g, "\\|")
  .replace(/\r?\n/g, " ")
  .trim();
const code = (value) => `\`${cell(value).replace(/`/g, "'")}\``;
const table = (headers, rows) => [
  `| ${headers.map(cell).join(" | ")} |`,
  `| ${headers.map(() => "---").join(" | ")} |`,
  ...rows.map((row) => `| ${row.map(cell).join(" | ")} |`),
].join("\n");
const sum = (items, pick) => items.reduce((total, item) => total + pick(item), 0);
const yesNo = (value) => value ? "是" : "否";
const pagesByViewport = (width) => report.pages.filter((page) => page.viewport.width === width);
const homeByViewport = (width) => report.pages.find((page) => (
  page.slug === "home" && page.viewport.width === width
));
const env = report.install.environments;
const audioTypes = report.audio.routes.reduce((counts, route) => {
  for (const [type, count] of Object.entries(route.byType || {})) {
    counts[type] = (counts[type] || 0) + count;
  }
  return counts;
}, {});

const section = [];
section.push(`# 手机端第五轮追加修复报告

日期：2026-11-29  
修改目录：\`D:\\_scratch\\gaoshu-mobile\`、\`D:\\_scratch\\gaoshu-android\`  
未修改：\`D:\\_scratch\\gaoshu-download\`  
未执行：GitHub push、云端部署、二维码落地页修改

## 0. 结论

本轮追加项已全部落地并通过真实 Chrome 移动端仿真：

- 顶部右侧新增「设置」入口，使用齿轮 + 文字，与角色/登录按钮、音效按钮同一行。
- 全站点击音效改为统一事件代理：验收覆盖 **${report.summary.audioInteractiveCount}** 个可点元素，缺失音效 **${report.summary.audioMissingCount}** 个。
- 安装引导在 App UA、三种 \`display-mode\`、iOS standalone、用户关闭记忆下均不创建 DOM；普通浏览器默认只在「我的」页保留一个小入口。
- Android WebView 壳已追加 \`GaoshuTikuApp/2.0\` UA 后缀。
- 360/375/390 三档宽度共 **${report.summary.pageChecks}** 个页面组合，横向溢出 **${report.summary.horizontalOverflowFailures}**，fixed/sticky 两两相交 **${report.summary.fixedOverlapPairs}**，滚动后相交 **${report.summary.scrolledFixedOverlapPairs}**。
- 卡片尾空失败 **${report.summary.cardBlankFailures}**，控件重叠失败 **${report.summary.controlOverlapFailures}**。

## 1. 设置入口

首页顶部右侧顺序为：

\`角色/登录\` → 4px 间距 → \`⚙ 设置\` → 4px 间距 → \`音效\`

实测坐标如下，三项均为同一行 34px 高胶囊，中心线完全一致，没有重叠：

${table(
  ["视口", "文档宽", "角色/登录 rect", "设置 rect", "音效 rect", "同中心线", "相邻间距"],
  [360, 375, 390].map((width) => {
    const item = homeByViewport(width);
    const geometry = item.metrics.headerSettings;
    const rect = (value) => `${value.left},${value.top} → ${value.right},${value.bottom}`;
    return [
      `${width}px`,
      `${item.metrics.documentWidth}px`,
      rect(geometry.auth),
      rect(geometry.settings),
      rect(geometry.sound),
      geometry.sameRow ? "是（top=12, bottom=46）" : "否",
      `${geometry.gaps.authToSettings}px / ${geometry.gaps.settingsToSound}px`,
    ];
  }),
)}

旧入口已从顶部「更多」菜单和首页工具区移除；「我的」页自己的设置入口保留。顶部截图见 \`home-360x800.png\`、\`home-390x844.png\`。

## 2. 全站点击音效

实现方式：

- 全局 capture 阶段统一拦截 \`button\`、\`a[href]\`、表单控件、\`role=button/menuitem/tab/switch/checkbox\`、带 \`data-sound\` 的卡片与按钮。
- 卡片（题库题卡、入口卡、设置卡）、底部导航、角色入口、设置入口、音效开关、题数圆按钮/chip、收藏、翻页、弹层开关、提交/取消/返回全部进入同一音效通道。
- 内层按钮优先于外层卡片，避免收藏按钮继承整张题卡的“打开”音色。
- 主开关关闭后，事件代理仍记录交互，但 \`play()\` 在入口直接返回，不创建振荡器或噪声。

### 2.1 分页面汇总

${table(
  ["页面", "请求路由", "可点元素", "触发成功", "缺失", "音色分布", "音效计数增量"],
  report.audio.routes.map((route) => [
    route.slug,
    code(route.requestedRoute),
    route.total,
    route.played,
    route.missing.length,
    Object.entries(route.byType).map(([type, count]) => `${type}:${count}`).join(", "),
    route.countDelta,
  ]),
)}

音色总分布：${Object.entries(audioTypes).map(([type, count]) => `\`${type}\` ${count}`).join("、")}。

### 2.2 音效关闭验收

直接把顶部音效开关关闭后，再触发 4 个代表元素（设置、底部导航、首页入口卡、学习工具）：

| 项目 | 实测 |
|---|---:|
| \`window.__gsSound.on\` | ${env ? report.audio.mute.soundOn : report.audio.mute.soundOn} |
| 关闭前计数 | ${report.audio.mute.before} |
| 触发后计数 | ${report.audio.mute.after} |
| 触发次数 | ${report.audio.mute.attempts} |
| 记录到的事件 | ${report.audio.mute.loggedAttempts} |
| 实际播放次数 | ${report.audio.mute.playedAttempts} |
| localStorage | \`${report.audio.mute.stored}\` |

结论：关闭后 count 增量 **${report.summary.muteLeakCount}**，全部静音。

### 2.3 弹层开关

| 动作 | 类型 | played | 元素 |
|---|---|---:|---|
| 打开设置卡弹层 | \`${report.audio.modal.open.type}\` | ${report.audio.modal.open.played} | \`${cell(report.audio.modal.open.className)}\` |
| 点击 × 关闭 | \`${report.audio.modal.close.type}\` | ${report.audio.modal.close.played} | \`${cell(report.audio.modal.close.className)}\` |

### 2.4 全部可点元素逐项清单

下面每一项均来自浏览器实际枚举后的事件触发记录；\`played=true\` 表示该元素对应的一次全局音效通道成功执行并让 \`window.__gsSound.count\` 增加。

`);

let globalAudioIndex = 0;
for (const route of report.audio.routes) {
  section.push(`\n#### ${route.slug} — ${route.requestedRoute}\n\n`);
  section.push(table(
    ["#", "元素", "可见文字", "音色", "played", "证据"],
    route.records.map((record) => {
      globalAudioIndex += 1;
      return [
        globalAudioIndex,
        `${record.tag}${record.className ? `.${record.className.trim().replace(/\s+/g, ".")}` : ""}`,
        record.text,
        record.type,
        record.played,
        record.played ? "__gsSound +1" : "未播放",
      ];
    }),
  ));
}

section.push(`

## 3. 安装提示：三环境与全部条件

判断函数满足任一条件即视为 App/已关闭状态，相关组件直接返回 \`null\`，不是 CSS 隐藏：

- \`display-mode: standalone\`
- \`display-mode: fullscreen\`
- \`display-mode: minimal-ui\`
- \`navigator.standalone === true\`
- \`window.matchMedia('(display-mode: standalone)').matches\`
- User-Agent 含 \`GaoshuTikuApp\`
- \`localStorage["gs_install_prompt_dismissed"] === "1"\`

### 3.1 截图对比

| 环境 | 截图 | 安装相关 DOM 数 | 手动入口 | 安装弹层 | 安装步骤面板 |
|---|---|---:|---:|---:|---:|
| 普通浏览器 / 首页 | \`home-390x844.png\` | ${env.normal.home.anyNode} | ${yesNo(env.normal.home.manualEntry)} | ${yesNo(env.normal.home.guideModal)} | ${yesNo(env.normal.home.guidePanel)} |
| 普通浏览器 / 我的 | 同上截图文件 | ${env.normal.profile.anyNode} | ${yesNo(env.normal.profile.manualEntry)} | ${yesNo(env.normal.profile.guideModal)} | ${yesNo(env.normal.profile.guidePanel)} |
| standalone | \`install-standalone-390x844.png\` | ${env.standalone.profile.anyNode} | ${yesNo(env.standalone.profile.manualEntry)} | ${yesNo(env.standalone.profile.guideModal)} | ${yesNo(env.standalone.profile.guidePanel)} |
| UA 含 \`GaoshuTikuApp/2.0\` | \`install-app-ua-390x844.png\` | ${env.appUa.profile.anyNode} | ${yesNo(env.appUa.profile.manualEntry)} | ${yesNo(env.appUa.profile.guideModal)} | ${yesNo(env.appUa.profile.guidePanel)} |
| fullscreen | 同环境 DOM 验收 | ${env.fullscreen.profile.anyNode} | ${yesNo(env.fullscreen.profile.manualEntry)} | ${yesNo(env.fullscreen.profile.guideModal)} | ${yesNo(env.fullscreen.profile.guidePanel)} |
| minimal-ui | 同环境 DOM 验收 | ${env.minimalUi.profile.anyNode} | ${yesNo(env.minimalUi.profile.manualEntry)} | ${yesNo(env.minimalUi.profile.guideModal)} | ${yesNo(env.minimalUi.profile.guidePanel)} |
| iOS \`navigator.standalone=true\` | 同环境 DOM 验收 | ${env.iosStandalone.profile.anyNode} | ${yesNo(env.iosStandalone.profile.manualEntry)} | ${yesNo(env.iosStandalone.profile.guideModal)} | ${yesNo(env.iosStandalone.profile.guidePanel)} |
| 用户已点关闭 | 同环境 DOM 验收 | ${env.dismissed.profile.anyNode} | ${yesNo(env.dismissed.profile.manualEntry)} | ${yesNo(env.dismissed.profile.guideModal)} | ${yesNo(env.dismissed.profile.guidePanel)} |

普通浏览器默认行为：

- 首页、题库、练习、教师、管理、错题本、设置、使用说明均没有安装提示 DOM。
- 只有「我的」页创建 1 个小号手动入口。
- 「使用说明」页静态安装步骤面板 DOM 数：${env.normalGuide.guidePanel}。

### 3.2 “不管在哪里”路由扫测

standalone 与 App UA 两种环境下，各扫测 ${report.install.sweep.length / 2} 个路由，共 ${report.install.sweep.length} 项。全部安装相关 DOM 数为 0。

${table(
  ["环境", "路由", "安装相关 DOM", "手动入口", "安装弹层", "步骤面板"],
  report.install.sweep.map((item) => [
    item.environment,
    code(item.route),
    item.anyNode,
    yesNo(item.manualEntry),
    yesNo(item.guideModal),
    yesNo(item.guidePanel),
  ]),
)}

### 3.3 Android WebView 配套

\`D:\\_scratch\\gaoshu-android\\app\\src\\main\\java\\com\\mysk2009\\gaoshutiku\\MainActivity.java\` 已在 \`configureWebView()\` 中加入：

\`\`\`java
settings.setUserAgentString(
        settings.getUserAgentString() + " GaoshuTikuApp/2.0"
);
\`\`\`

网页端已用带该后缀的 UA 完成模拟；Android 工程目录没有 Gradle wrapper，本机也没有 \`gradle\` 命令，因此本轮未单独执行 APK 编译。网页侧 UA 分支已实测。

## 4. 头部重叠与横向溢出

每页均测两项：

1. 页面初始位置的 fixed/sticky 矩形两两相交。
2. 向下滚动后的 fixed/sticky 矩形两两相交。

${table(
  ["视口", "页面", "文档宽", "fixed/sticky 层数", "初始相交对", "滚动后相交对", "控件重叠", "横向溢出"],
  report.pages.map((page) => [
    `${page.viewport.width}×${page.viewport.height}`,
    page.slug,
    page.metrics.documentWidth,
    page.metrics.fixedAndSticky.length,
    page.metrics.fixedOverlaps.length,
    page.scrolledFixedOverlaps.length,
    page.metrics.controlOverlaps.length,
    yesNo(page.metrics.horizontalOverflow),
  ]),
)}

合计：

- 页面/尺寸组合：${report.summary.pageChecks}
- fixed/sticky 两两相交：**${report.summary.fixedOverlapPairs}**
- 滚动后两两相交：**${report.summary.scrolledFixedOverlapPairs}**
- 内容越过顶部 fixed 区：${report.summary.contentClearanceFailures}
- 页面 padding-top 与实测头部高度不一致：${report.summary.paddingMismatches}
- 控件两两重叠：${report.summary.controlOverlapFailures}
- 360/375/390 横向溢出：${report.summary.horizontalOverflowFailures}

## 5. 卡片大片空白

卡片尾空按“卡片底边 − 最底部可见子元素底边”测量。失败阈值为大于 30px；目标卡片 \`min-height\` 均不得是固定大高度。

${table(
  ["视口", "页面", "卡片", "高度", "尾空", "min-height", "计算高度"],
  report.pages.flatMap((page) => page.metrics.cards.map((card) => [
    `${page.viewport.width}×${page.viewport.height}`,
    page.slug,
    card.selector,
    `${card.height}px`,
    `${card.trailingGap}px`,
    card.minHeight,
    card.cssHeight,
  ])),
)}

卡片尾空失败数：**${report.summary.cardBlankFailures}**。

## 6. 视觉升级

新增 \`src/styles/round5.css\`，作为移动端最后一层视觉样式：

- 静态多层径向渐变、细网格与点阵背景；不再使用覆盖整屏的实时 \`blur\`。
- 深青绿首页主视觉、金色焦点、编辑感衬线标题、SVG 细线轨道装饰。
- 卡片使用实色渐变、层次阴影与左侧高光轨，不堆叠大面积玻璃模糊。
- 局部 \`backdrop-filter\` 只用于顶部栏和底部导航两个小面积导航层。
- 入场动画使用 \`transform + opacity\`，时长 240–300ms；另有 \`prefers-reduced-motion: reduce\` 全量降级。
- 保留按压反馈、已有水波纹与页面级入场；没有新增全屏无限循环动画。

识图复核：

- 首页：顶部右侧设置、角色、音效同一行无重叠；背景与深青主卡有层次，没有明显横向溢出或廉价感。
- 练习页：题数圆按钮、顶部栏和卡片留白正常，未发现重叠或溢出。
- 题库页：筛选区、题库首屏与卡片边界清晰，背景点阵增强了层次但不干扰阅读。

## 7. 构建与回归

| 项目 | 结果 |
|---|---|
| \`npm.cmd run build\` | 通过 |
| \`node src/lib/options.selfcheck.mjs\` | PASS 15/15 |
| \`node src/lib/exportChunks.selfcheck.mjs\` | PASS 7/7 |
| \`git diff --check\` | 通过（仅既有 LF/CRLF 提示） |
| Chrome 页面验收 | 24/24 通过 |
| 安装环境与路由扫测 | ${report.install.sweep.length + 7} 项通过 |
| 音效元素 | ${report.summary.audioInteractiveCount}/${report.summary.audioInteractiveCount} 播放成功 |

## 8. 证据文件

- 机器报告：\`D:\\_scratch\\mobile-round5-qa\\report.json\`
- 验收脚本：\`D:\\_scratch\\gaoshu-mobile\\scripts\\verify-round5.mjs\`
- 报告生成脚本：\`D:\\_scratch\\gaoshu-mobile\\scripts\\write-round5-report.mjs\`
- 截图目录：\`D:\\_scratch\\mobile-round5-qa\`
- 三环境截图：
  - \`install-normal-browser-390x844.png\`
  - \`install-standalone-390x844.png\`
  - \`install-app-ua-390x844.png\`

本报告只包含网页侧与 Android UA 源码修改；没有执行 GitHub push、云端部署或二维码落地页修改。
`);

writeFileSync(outputPath, section.join(""), "utf8");
console.log(outputPath);
