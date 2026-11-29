// Round 9 mobile layout audit: card insets and bottom dock occlusion.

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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round9-qa";
const reportPath = process.env.ROUND9_REPORT || "D:/_scratch/mobile_round9_report.md";
const previewPort = Number(process.env.PREVIEW_PORT || 4191);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const mobileUa =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const account = {
  nickname: `第九轮${Math.random().toString(36).slice(2, 7).toUpperCase()}`,
  password: "round9pass",
};

const cardSelector = [
  ".card",
  ".panel",
  ".qcard",
  ".state-card",
  ".question-card",
  ".practice-card",
  ".result-card",
  ".settings-hub-card",
  ".sync-submit-card",
  ".tile-card",
  ".preview-card",
  ".roster-format-card",
  ".import-admin-card",
  ".import-ai-card",
  ".import-warning-panel",
  ".review-ai-card",
  ".wb-app-hero",
  ".wb-study-summary",
  ".wb-action-card",
  ".hero-band",
  ".book-entry",
  ".profile-section",
  ".profile-stats > div",
  ".bank-actions",
  ".bank-toolbar",
  ".bank-selection",
  ".bank-page .side",
  ".bank-page .side-tree-panel",
  ".bank-page .side-filter-panel",
  ".guide-install-panel",
  ".guide-install-method",
  ".install-app-button",
  '[class$="-card"]',
  '[class$="-panel"]',
].join(",");

mkdirSync(artifactDir, { recursive: true });
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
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
        resolve(params) {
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

async function navigate(cdp, route) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(700);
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

const fillExpression = (selector, index, value) => `(() => {
  const input = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function clickByText(cdp, selector, text) {
  const ok = await cdp.evaluate(`(() => {
    const element = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .find((node) => node.textContent.trim() === ${JSON.stringify(text)});
    if (!element) return false;
    element.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Clickable not found: ${selector} ${text}`);
}

const cardAuditExpression = (selector) => `(() => {
  const selector = ${JSON.stringify(selector)};
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none" && style.visibility !== "hidden";
  };
  const nameOf = (element) => {
    const classes = Array.from(element.classList).slice(0, 3).join(".");
    return element.tagName.toLowerCase() + (classes ? "." + classes : "");
  };
  const firstTextGap = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.textContent.trim()) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || ["SCRIPT", "STYLE", "NOSCRIPT"].includes(parent.tagName)) {
          return NodeFilter.FILTER_REJECT;
        }
        return visible(parent) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      },
    });
    let node = walker.nextNode();
    while (node) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = range.getBoundingClientRect();
      range.detach();
      if (rect.width > 0 && rect.height > 0) {
        const cardRect = element.getBoundingClientRect();
        const borderLeft = parseFloat(getComputedStyle(element).borderLeftWidth) || 0;
        return Math.round((rect.left - cardRect.left - borderLeft) * 10) / 10;
      }
      node = walker.nextNode();
    }
    return null;
  };
  return Array.from(document.querySelectorAll(selector))
    .filter(visible)
    .map((element) => {
      const style = getComputedStyle(element);
      const padding = {
        top: Math.round((parseFloat(style.paddingTop) || 0) * 10) / 10,
        right: Math.round((parseFloat(style.paddingRight) || 0) * 10) / 10,
        bottom: Math.round((parseFloat(style.paddingBottom) || 0) * 10) / 10,
        left: Math.round((parseFloat(style.paddingLeft) || 0) * 10) / 10,
      };
      const firstTextLeft = firstTextGap(element);
      return {
        name: nameOf(element),
        text: element.innerText.trim().replace(/\\s+/g, " ").slice(0, 28),
        padding,
        firstTextLeft,
        paddingPass: Object.values(padding).every((value) => value >= 16),
        textPass: firstTextLeft === null || firstTextLeft >= 20,
      };
    });
})()`;

const bottomAuditExpression = (selector) => `(async () => {
  const cardSelector = ${JSON.stringify(selector)};
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((done) => setTimeout(done, 260));
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((done) => setTimeout(done, 120));
  const dock = document.querySelector(".mobile-dock");
  const page = document.querySelector("main.page");
  if (!dock || !page) return { error: "missing dock or page" };
  const dockRect = dock.getBoundingClientRect();
  const pageStyle = getComputedStyle(page);
  const paddingBottom = Math.round((parseFloat(pageStyle.paddingBottom) || 0) * 10) / 10;
  const dockHeight = Math.round(dockRect.height * 10) / 10;
  const interactiveSelector = "a[href],button,input,select,textarea,[role=button],[tabindex]:not([tabindex='-1'])";
  const interactive = Array.from(document.querySelectorAll(interactiveSelector)).filter((element) => {
    if (dock.contains(element)) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none" && style.visibility !== "hidden"
      && style.pointerEvents !== "none" && !element.disabled;
  });
  const bad = interactive.map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      name: element.tagName.toLowerCase() + (element.className ? "." + String(element.className).trim().replace(/\\s+/g, ".") : ""),
      text: (element.innerText || element.getAttribute("aria-label") || "").trim().replace(/\\s+/g, " ").slice(0, 32),
      top: Math.round(rect.top * 10) / 10,
      bottom: Math.round(rect.bottom * 10) / 10,
    };
  }).filter((item) => item.bottom > dockRect.top + 0.5);
  return {
    pathname: location.pathname,
    viewport: { width: innerWidth, height: innerHeight },
    dockTop: Math.round(dockRect.top * 10) / 10,
    dockHeight,
    paddingBottom,
    requiredPadding: Math.round((dockHeight + 24) * 10) / 10,
    paddingPass: paddingBottom >= dockHeight + 24 - 0.5,
    interactiveCount: interactive.length,
    bad,
    cardCount: document.querySelectorAll(cardSelector).length,
  };
})()`;

const routes = [
  { route: "/home", name: "首页", waitMs: 900 },
  { route: "/bank", name: "题库", waitMs: 1300, shot: "round9-bank-390x844.png" },
  { route: "/practice/start", name: "练习", waitMs: 900, shot: "round9-practice-390x844.png" },
  { route: "/me", name: "档案", waitMs: 1300, shot: "round9-profile-390x844.png" },
  { route: "/books/wrong", name: "错题本", waitMs: 1100 },
  { route: "/books/favorite", name: "收藏本", waitMs: 1100 },
  { route: "/diagnostic", name: "诊断", waitMs: 900 },
  { route: "/settings", name: "设置", waitMs: 900 },
  { route: "/guide", name: "说明", waitMs: 900 },
  { route: "/about", name: "免责声明", waitMs: 900 },
  { route: "/teacher", name: "教师守卫", waitMs: 900 },
  { route: "/admin/import", name: "管理员入口", waitMs: 900 },
];

const results = {
  generatedAt: new Date().toISOString(),
  viewport,
  account,
  build: null,
  rootRedirect: null,
  cards: [],
  pages: [],
  screenshots: {},
};

function markdownReport() {
  const cardRows = results.cards.map((card) => {
    const p = card.padding;
    return `| ${card.page} | ${card.name} | ${card.text || "-"} | ${p.top} / ${p.right} / ${p.bottom} / ${p.left} | ${card.firstTextLeft ?? "-"} | ${card.paddingPass && card.textPass ? "是" : "否"} |`;
  });
  const pageRows = results.pages.map((page) => (
    `| ${page.name} | ${page.pathname} | ${page.paddingBottom} | ${page.dockHeight} | ${page.requiredPadding} | ${page.interactiveCount} | ${page.bad.length} | ${page.paddingPass && page.bad.length === 0 ? "是" : "否"} |`
  ));
  return `# 手机端第九轮报告

## 验收摘要

- 构建：${results.build?.ok ? "通过" : "未通过"}（exit ${results.build?.status ?? "-"}）
- 根路径：${results.rootRedirect?.from || "/"} → ${results.rootRedirect?.to || "-"}
- 卡片不达标：${results.cards.filter((card) => !card.paddingPass || !card.textPass).length}
- 底部遮挡不达标：${results.pages.reduce((sum, page) => sum + page.bad.length, 0)}
- 页面底部安全区不达标：${results.pages.filter((page) => !page.paddingPass).length}
- 视口：${viewport.width} × ${viewport.height}

## 卡片内边距检测

检测范围：.card / .panel / .qcard、语义上以 -card/-panel 结尾的容器，以及首页、档案、练习、题库、设置、说明和守卫页的显式卡片容器。padding 顺序为「上 / 右 / 下 / 左」，单位 px；首字偏移是首个文字字形到卡片左内边框的距离，要求 ≥ 20px。

| 页面 | 元素 | 文本 | 四向 padding | 首字偏移 | 全部 ≥16 且首字 ≥20 |
| --- | --- | --- | --- | --- | --- |
${cardRows.join("\n")}

## 底部导航遮挡检测

| 页面 | 路径 | 内容区 padding-bottom | 导航高度 | 要求 ≥ | 可点元素 | 不达标数 | 通过 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${pageRows.join("\n")}

## 截图

- 档案页：${results.screenshots.profile || "-"}
- 练习页：${results.screenshots.practice || "-"}
- 题库页：${results.screenshots.bank || "-"}

## 备注

- 本脚本滚动到每页底部后逐页检查可点击元素；判定条件为 element.bottom ≤ dock.top。
- 本报告由 node scripts/verify-round9-layout.mjs 生成。
`;
}

const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
if (!process.env.SKIP_BUILD) {
  const build = spawnSync(process.execPath, [viteBin, "build"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  results.build = { status: build.status, ok: build.status === 0 };
  if (build.status !== 0) throw new Error(`npm run build failed: ${build.status}`);
} else {
  results.build = { status: null, ok: true, skipped: true };
}

const preview = spawn(process.execPath, [
  viteBin, "preview", "--host", "127.0.0.1",
  "--port", String(previewPort), "--strictPort",
], { cwd: rootDir, windowsHide: true, stdio: "ignore" });
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round9-"));
const chrome = spawn(chromePath, [
  "--headless=new",
  "--no-sandbox",
  "--disable-gpu",
  "--disable-dev-shm-usage",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--remote-debugging-port=0",
  `--user-data-dir=${profileDir}`,
  previewUrl,
], { windowsHide: true, stdio: "ignore" });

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
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Emulation.setUserAgentOverride", {
    userAgent: mobileUa,
    platform: "Linux armv8l",
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
        sessionStorage.removeItem("gs_admin");
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n") && document.querySelector("#p")`, "login form");
  await clickByText(cdp, "button", "注册");
  await waitFor(cdp, `document.querySelector("#c")`, "register form");
  await evaluate(fillExpression("#n", 0, account.nickname));
  await evaluate(fillExpression("#p", 0, account.password));
  await evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".wb-role-student")`, "student workbench");
  await delay(500);

  await navigate(cdp, "/");
  await waitFor(cdp, `location.pathname === "/home"`, "root redirect", 6000);
  results.rootRedirect = { from: "/", to: await evaluate("location.pathname") };

  for (const page of routes) {
    await navigate(cdp, page.route);
    await waitFor(cdp, `document.querySelector("main.page") && document.querySelector(".mobile-dock")`, `${page.name} shell`);
    await delay(page.waitMs);
    const cards = await evaluate(cardAuditExpression(cardSelector));
    results.cards.push(...cards.map((card) => ({ ...card, page: page.name })));
    if (page.shot) {
      const key = page.shot.includes("profile") ? "profile" : page.shot.includes("practice") ? "practice" : "bank";
      results.screenshots[key] = await capture(cdp, page.shot);
    }
    const bottom = await evaluate(bottomAuditExpression(cardSelector));
    results.pages.push({ name: page.name, ...bottom });
  }

  results.ok = results.cards.every((card) => card.paddingPass && card.textPass)
    && results.pages.every((page) => page.paddingPass && page.bad.length === 0)
    && !results.pages.some((page) => page.error);
  writeFileSync(join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  writeFileSync(reportPath, markdownReport());
  console.log(JSON.stringify({
    ok: results.ok,
    cards: results.cards.length,
    cardFailures: results.cards.filter((card) => !card.paddingPass || !card.textPass).length,
    pages: results.pages.length,
    bottomFailures: results.pages.reduce((sum, page) => sum + page.bad.length, 0),
    paddingFailures: results.pages.filter((page) => !page.paddingPass).length,
    screenshots: results.screenshots,
    reportPath,
  }, null, 2));
  if (!results.ok) process.exitCode = 1;
} catch (error) {
  results.ok = false;
  results.error = error?.stack || String(error);
  writeFileSync(join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  writeFileSync(reportPath, markdownReport());
  console.error(results.error);
  process.exitCode = 1;
} finally {
  try { cdp?.socket?.close(); } catch {}
  stopProcess(chrome);
  stopProcess(preview);
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
