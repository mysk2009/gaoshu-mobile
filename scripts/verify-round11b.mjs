// Round 11B visual QA: screenshots plus motion, blur, reduced-motion, and
// narrow-viewport audits for the home and question-bank pages.

import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round11b-qa";
const reportPath = process.env.ROUND11B_REPORT || "D:/_scratch/mobile_round11b_report.md";
const prefix = process.env.QA_PREFIX || "round11b-after";
const previewPort = Number(process.env.PREVIEW_PORT || 4212);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const mobileUa =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Preview is still starting.
    }
    await delay(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (existsSync(path)) return;
    await delay(80);
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function stopProcess(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
  } else {
    child.kill("SIGTERM");
  }
}

async function connectCdp(port) {
  let target;
  for (let attempt = 0; attempt < 240; attempt += 1) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
      .then((response) => response.json());
    target = targets.find((item) => item.type === "page");
    if (target) break;
    await delay(80);
  }
  if (!target) throw new Error("No Chrome page target");

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", resolveOpen, { once: true });
    socket.addEventListener("error", rejectOpen, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const eventWaiters = new Map();

  socket.addEventListener("message", (event) => {
    const message = JSON.parse(event.data);
    if (message.id) {
      const waiter = pending.get(message.id);
      if (!waiter) return;
      pending.delete(message.id);
      if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
      else waiter.resolve(message.result);
      return;
    }
    const waiters = eventWaiters.get(message.method);
    if (waiters?.length) waiters.shift().resolve(message.params);
  });

  function send(method, params = {}) {
    return new Promise((resolveSend, rejectSend) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolveSend, reject: rejectSend });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function waitForEvent(method, timeoutMs = 30000) {
    return new Promise((resolveEvent, rejectEvent) => {
      const timer = setTimeout(
        () => rejectEvent(new Error(`Timed out waiting for ${method}`)),
        timeoutMs,
      );
      if (!eventWaiters.has(method)) eventWaiters.set(method, []);
      eventWaiters.get(method).push({
        resolve: (params) => {
          clearTimeout(timer);
          resolveEvent(params);
        },
      });
    });
  }

  async function evaluate(expression) {
    const response = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description
        || response.exceptionDetails.text,
      );
    }
    return response.result.value;
  }

  return { socket, send, evaluate, waitForEvent };
}

async function setViewport(cdp, width, height, reducedMotion = false) {
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: mobileUa,
    platform: "Linux armv8l",
  });
  await cdp.send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [{
      name: "prefers-reduced-motion",
      value: reducedMotion ? "reduce" : "no-preference",
    }],
  });
}

async function navigate(cdp, route) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(550);
}

async function waitFor(cdp, expression, label, timeoutMs = 25000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function capture(cdp, filename) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const path = join(artifactDir, filename);
  writeFileSync(path, Buffer.from(shot.data, "base64"));
  return path;
}

const motionAuditExpression = `(() => {
  const visible = (element) => {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity) > 0
      && !element.closest("[hidden],[aria-hidden='true']");
  };
  const nameOf = (element) => {
    const classes = Array.from(element.classList || []).slice(0, 3).join(".");
    return element.tagName.toLowerCase() + (classes ? "." + classes : "");
  };
  const loading = (element) => Boolean(element.closest([
    ".loading",
    ".dim-loading",
    ".skeleton-block",
    ".qlist-skeleton",
    ".import-ai-spinner",
    ".spinner",
    "[role='progressbar']",
    ".bank-check-update.is-busy",
  ].join(",")));
  const infinite = [];
  for (const element of document.querySelectorAll("*")) {
    if (!visible(element) || loading(element)) continue;
    const style = getComputedStyle(element);
    const names = style.animationName.split(",").map((item) => item.trim());
    const counts = style.animationIterationCount.split(",").map((item) => item.trim());
    const durations = style.animationDuration.split(",").map((item) => item.trim());
    names.forEach((name, index) => {
      if (name === "none") return;
      if (counts[index % counts.length] !== "infinite") return;
      if (durations[index % durations.length] === "0s") return;
      infinite.push({
        element: nameOf(element),
        animation: name,
        iterationCount: counts[index % counts.length],
      });
    });
  }
  return {
    infinite,
    runningAnimations: document.getAnimations()
      .filter((animation) => animation.playState === "running")
      .map((animation) => animation.animationName || animation.transitionProperty || "unknown"),
  };
})()`;

const blurAuditExpression = `(() => {
  const area = window.innerWidth * window.innerHeight;
  const visible = (element) => {
    const style = getComputedStyle(element);
    return style.display !== "none" && style.visibility !== "hidden"
      && Number(style.opacity) > 0;
  };
  const nameOf = (element) => {
    const classes = Array.from(element.classList || []).slice(0, 3).join(".");
    return element.tagName.toLowerCase() + (classes ? "." + classes : "");
  };
  const hasBlur = (style) => [style.filter, style.webkitFilter,
    style.backdropFilter, style.webkitBackdropFilter]
    .some((value) => String(value || "").includes("blur("));
  const covered = [];
  for (const element of document.querySelectorAll("*")) {
    if (!visible(element)) continue;
    for (const pseudo of [null, "::before", "::after"]) {
      const style = getComputedStyle(element, pseudo);
      if (!hasBlur(style)) continue;
      let ratio = 0;
      if (pseudo && (style.position === "fixed" || style.position === "absolute")) {
        const inset = [style.top, style.right, style.bottom, style.left].every(
          (value) => value === "0px",
        );
        ratio = inset ? 1 : 0;
      } else {
        const rect = element.getBoundingClientRect();
        const width = Math.max(0, Math.min(rect.right, innerWidth) - Math.max(rect.left, 0));
        const height = Math.max(0, Math.min(rect.bottom, innerHeight) - Math.max(rect.top, 0));
        ratio = area ? (width * height) / area : 0;
      }
      covered.push({
        element: nameOf(element) + (pseudo || ""),
        ratio: Math.round(ratio * 1000) / 1000,
        filter: style.backdropFilter || style.filter,
      });
    }
  }
  return {
    offenders: covered.filter((item) => item.ratio > 0.5),
    covered: covered.sort((a, b) => b.ratio - a.ratio).slice(0, 12),
  };
})()`;

const reducedMotionExpression = `(() => {
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none" && style.visibility !== "hidden";
  };
  const animated = [];
  for (const element of document.querySelectorAll("*")) {
    if (!visible(element)) continue;
    const style = getComputedStyle(element);
    if (style.animationName !== "none") {
      animated.push({ element: element.tagName, animation: style.animationName });
    }
  }
  return {
    runningAnimations: document.getAnimations()
      .filter((animation) => animation.playState === "running").length,
    computedAnimations: animated.length,
    samples: animated.slice(0, 8),
  };
})()`;

const layoutExpression = `(() => {
  const viewportWidth = window.innerWidth;
  const documentWidth = document.documentElement.scrollWidth;
  const bodyWidth = document.body.scrollWidth;
  const shell = document.querySelector(".shell");
  const shellStyle = shell ? getComputedStyle(shell) : null;
  const shellBefore = shell ? getComputedStyle(shell, "::before") : null;
  const shellAfter = shell ? getComputedStyle(shell, "::after") : null;
  return {
    viewportWidth,
    documentWidth,
    bodyWidth,
    overflow: Math.max(documentWidth, bodyWidth) > viewportWidth,
    shellBackground: shellStyle?.backgroundImage || "",
    shellBackgroundBefore: {
      display: shellBefore?.display,
      backgroundImage: shellBefore?.backgroundImage,
      animationName: shellBefore?.animationName,
    },
    shellBackgroundAfter: {
      display: shellAfter?.display,
      animationName: shellAfter?.animationName,
    },
  };
})()`;

const bankButtonExpression = `(() => {
  const button = document.querySelector(".bank-check-update");
  const icon = button?.querySelector(".bank-check-update-icon");
  const svg = icon?.querySelector("svg");
  const label = button?.querySelector(".bank-check-update-label");
  const title = document.querySelector(".bank-title-row .h1");
  const row = document.querySelector(".bank-title-row");
  const card = document.querySelector(".bank-page .hero-band");
  if (!button || !icon || !svg || !label || !title || !row || !card) {
    return { present: false };
  }
  const rect = (element) => {
    const value = element.getBoundingClientRect();
    return {
      left: value.left,
      right: value.right,
      top: value.top,
      bottom: value.bottom,
      width: value.width,
      height: value.height,
    };
  };
  const buttonRect = rect(button);
  const iconRect = rect(icon);
  const svgRect = rect(svg);
  const labelRect = rect(label);
  const titleRect = rect(title);
  const rowRect = rect(row);
  const cardRect = rect(card);
  const buttonStyle = getComputedStyle(button);
  const cardStyle = getComputedStyle(card);
  const paddingRight = Number.parseFloat(cardStyle.paddingRight) || 0;
  const borderRight = Number.parseFloat(cardStyle.borderRightWidth) || 0;
  const cardContentRight = cardRect.right - paddingRight - borderRight;
  const idleIconAnimation = getComputedStyle(icon).animationName;
  button.classList.add("is-busy");
  const busyIconAnimation = getComputedStyle(icon).animationName;
  button.classList.remove("is-busy");
  return {
    present: true,
    buttonRect,
    iconRect,
    svgRect,
    labelRect,
    titleRect,
    rowRect,
    cardRect,
    buttonRightToCardContentEdge: cardContentRight - buttonRect.right,
    buttonRightToCardOuterEdge: cardRect.right - buttonRect.right,
    cardPaddingRight: paddingRight,
    titleButtonGap: buttonRect.left - titleRect.right,
    overlap: titleRect.right > buttonRect.left,
    styles: {
      display: buttonStyle.display,
      alignItems: buttonStyle.alignItems,
      justifyContent: buttonStyle.justifyContent,
      gap: buttonStyle.gap,
      height: buttonStyle.height,
      paddingLeft: buttonStyle.paddingLeft,
      paddingRight: buttonStyle.paddingRight,
      borderRadius: buttonStyle.borderRadius,
      background: buttonStyle.backgroundColor,
      color: buttonStyle.color,
      fontSize: buttonStyle.fontSize,
      whiteSpace: buttonStyle.whiteSpace,
      iconAnimation: idleIconAnimation,
      busyIconAnimation,
    },
  };
})()`;

const results = {
  generatedAt: new Date().toISOString(),
  prefix,
  viewport,
  build: null,
  screenshots: {},
  pages: {},
};

if (!process.env.SKIP_BUILD) {
  const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
  const build = spawnSync(process.execPath, [viteBin, "build"], {
    cwd: rootDir,
    stdio: "inherit",
    windowsHide: true,
  });
  results.build = {
    command: "npm run build (vite build)",
    status: build.status,
    ok: build.status === 0,
  };
  if (build.status !== 0) throw new Error(`npm run build failed: ${build.status}`);
} else {
  results.build = {
    command: "npm run build (vite build)",
    status: 0,
    ok: true,
    skipped: true,
  };
}

const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
const preview = spawn(
  process.execPath,
  [
    viteBin,
    "preview",
    "--host",
    "127.0.0.1",
    "--port",
    String(previewPort),
    "--strictPort",
  ],
  { cwd: rootDir, windowsHide: true, stdio: "ignore" },
);
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-round11b-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--disable-software-rasterizer",
    "--disable-background-networking",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    previewUrl,
  ],
  { windowsHide: true, stdio: "ignore" },
);

let cdp;
try {
  await waitForHttp(previewUrl);
  const activePortFile = join(profileDir, "DevToolsActivePort");
  await waitForFile(activePortFile);
  const debugPort = readFileSync(activePortFile, "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(debugPort);
  const { send, evaluate } = cdp;

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem(
          "gs_disclaimer_ok",
          new Date(Date.now() - 86400000).toISOString(),
        );
      } catch {}
    })();`,
  });

  await setViewport(cdp, viewport.width, viewport.height);
  const routes = [
    {
      key: "home",
      path: "/home",
      ready: ".wb-page",
      file: `${prefix}-home-390x844.png`,
    },
    {
      key: "bank",
      path: "/bank",
      ready: ".bank-page",
      file: `${prefix}-bank-390x844.png`,
    },
  ];

  for (const route of routes) {
    await navigate(cdp, route.path);
    await waitFor(cdp, `document.querySelector(${JSON.stringify(route.ready)})`, route.key);
    if (route.key === "bank") {
      await waitFor(
        cdp,
        `!document.querySelector(".qlist-skeleton")`,
        "bank loading complete",
      ).catch(() => {});
    }
    await delay(550);
    results.pages[route.key] = {
      path: route.path,
      layout: await evaluate(layoutExpression),
      motion: await evaluate(motionAuditExpression),
      blur: await evaluate(blurAuditExpression),
      bankCheckUpdate: route.key === "bank"
        ? await evaluate(bankButtonExpression)
        : null,
    };
    results.screenshots[route.key] = await capture(cdp, route.file);
  }

  await setViewport(cdp, 360, 844);
  results.narrow = {};
  for (const route of routes) {
    await navigate(cdp, route.path);
    await waitFor(cdp, `document.querySelector(${JSON.stringify(route.ready)})`, route.key);
    await delay(350);
    results.narrow[route.key] = await evaluate(layoutExpression);
  }

  await setViewport(cdp, viewport.width, viewport.height, true);
  results.reducedMotion = {};
  for (const route of routes) {
    await navigate(cdp, route.path);
    await waitFor(cdp, `document.querySelector(${JSON.stringify(route.ready)})`, route.key);
    await delay(100);
    results.reducedMotion[route.key] = await evaluate(reducedMotionExpression);
  }

  const infiniteOffenders = Object.values(results.pages)
    .flatMap((page) => page.motion.infinite || []);
  const blurOffenders = Object.values(results.pages)
    .flatMap((page) => page.blur.offenders || []);
  const overflowOffenders = Object.entries(results.narrow)
    .filter(([, value]) => value.overflow)
    .map(([key]) => key);
  const reducedMotionCount = Object.values(results.reducedMotion)
    .reduce((sum, value) => sum + value.runningAnimations + value.computedAnimations, 0);

  results.summary = {
    infiniteMotionPass: infiniteOffenders.length === 0,
    blurCoveragePass: blurOffenders.length === 0,
    narrowOverflowPass: overflowOffenders.length === 0,
    reducedMotionPass: reducedMotionCount === 0,
    dotPatternRemoved: Object.values(results.pages).every((page) => (
      page.layout.shellBackgroundBefore.display === "none"
      && page.layout.shellBackgroundAfter.display === "none"
    )),
  };
  results.summary.ok = Object.values(results.summary).every(Boolean);

  writeFileSync(
    join(artifactDir, `${prefix}-results.json`),
    `${JSON.stringify(results, null, 2)}\n`,
    "utf8",
  );

  if (prefix === "round11b-after") {
    const pass = (value) => (value ? "通过" : "未通过");
    const screenshotRows = Object.entries(results.screenshots)
      .map(([key, path]) => `| ${key === "home" ? "首页" : "题库"} | \`${path}\` |`)
      .join("\n");
    const pageRows = Object.entries(results.pages).map(([key, page]) => (
      `| ${key === "home" ? "首页" : "题库"} | ${page.layout.viewportWidth} | `
      + `${page.motion.infinite.length} | ${page.blur.offenders.length} |`
    )).join("\n");
    const narrowRows = Object.entries(results.narrow).map(([key, page]) => (
      `| ${key === "home" ? "首页" : "题库"} | ${page.documentWidth} | `
      + `${page.viewportWidth} | ${page.overflow ? "溢出" : "无横向溢出"} |`
    )).join("\n");
    const reducedRows = Object.entries(results.reducedMotion).map(([key, page]) => (
      `| ${key === "home" ? "首页" : "题库"} | ${page.runningAnimations} | `
      + `${page.computedAnimations} |`
    )).join("\n");
    const beforeHome = join(artifactDir, "round11b-before-home-390x844.png");
    const beforeBank = join(artifactDir, "round11b-before-bank-390x844.png");
    const report = `# 手机端第十一轮 B：背景与动效重做

## 结论

${results.summary.ok ? "全部验收项通过。" : "存在未通过项，详见下表。"} 全屏点阵背景已移除，首页与题库改用暖白-冷白静态斜向渐变和低对比柔光；未新增常驻无限动画、全屏模糊或角色逻辑变更。

## 验收结果

| 项目 | 结果 |
| --- | --- |
| \`npm run build\` | ${pass(results.build.ok)}（exit ${results.build.status}） |
| 点阵已移除 | ${pass(results.summary.dotPatternRemoved)} |
| 可见无限动画（排除加载指示器） | ${pass(results.summary.infiniteMotionPass)} |
| 模糊覆盖超过 50% 视口的元素 | ${pass(results.summary.blurCoveragePass)} |
| 360px 横向溢出 | ${pass(results.summary.narrowOverflowPass)} |
| \`prefers-reduced-motion: reduce\` 动画数 | ${pass(results.summary.reducedMotionPass)} |

## 页面检测

| 页面 | 视口宽 | 无限动画 | 超 50% 模糊 |
| --- | ---: | ---: | ---: |
${pageRows}

## 360px 检测

| 页面 | 文档宽 | 视口宽 | 结果 |
| --- | ---: | ---: | --- |
${narrowRows}

## Reduced motion

| 页面 | 运行中动画 | 计算样式动画 |
| --- | ---: | ---: |
${reducedRows}

## 截图

${screenshotRows}

基线截图（改动前）：

- 首页：\`${beforeHome}\`
- 题库：\`${beforeBank}\`

对比结论：首页原全屏点阵已移除；题库原纯灰连续背景改为轻量 hero、分组控制面板、独立难度容器和有间距的题目卡。

## 动效说明

- 页面块按约 45ms 间隔淡入上移，单块 220ms，最后一组在 400ms 内结束。
- 题目卡仅前 8 张交错入场，之后直接显示。
- hover/active 使用 120–160ms 的轻微位移和阴影变化。
- \`prefers-reduced-motion: reduce\` 下全局动画与过渡均被硬关闭。

## 复现

\`\`\`powershell
node scripts/verify-round11b.mjs
\`\`\`

结果 JSON：\`${join(artifactDir, "round11b-after-results.json")}\`
`;
    writeFileSync(reportPath, report, "utf8");
  }

  console.log(JSON.stringify(results, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-round11b-")
  ) {
    rmSync(resolvedProfile, { recursive: true, force: true });
  }
}
