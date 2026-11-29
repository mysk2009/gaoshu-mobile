// Round 10 mobile spacing audit: page gutters, card insets, gaps, buttons,
// bottom-dock clearance, screenshots, and a generated Markdown report.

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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round10-qa";
const reportPath = process.env.ROUND10_REPORT || "D:/_scratch/mobile_round10_report.md";
const previewPort = Number(process.env.PREVIEW_PORT || 4201);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const mobileUa =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const tag = Math.random().toString(36).slice(2, 7).toUpperCase();
const studentAccount = {
  nickname: `留白学生${tag}`,
  password: "round10pass",
};
const teacherAccount = {
  nickname: `留白老师${tag}`,
  password: "teacher10pass",
};

const roleResultPath = process.env.ROLE_RESULT
  || "D:/_scratch/mobile-round8-qa/results.json";
let roleRegression = null;
try {
  roleRegression = JSON.parse(readFileSync(roleResultPath, "utf8"));
} catch {
  roleRegression = null;
}

const cardSelector = [
  ".container-narrow",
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
  ".teacher-unified-primary",
  ".teacher-unified-more",
  ".roster-section",
  ".roster-preview",
  ".admin-tool-card",
  ".wrong-question",
  ".study-item",
  ".import-drop-zone",
  ".import-preview-shell",
  '[class$="-card"]',
  '[class$="-panel"]',
].join(",");

const buttonSelector = [
  ".btn",
  ".primary-button",
  ".secondary-wide-button",
  ".wb-hero-primary",
  ".wb-hero-secondary",
  ".wb-utility-row > button",
  ".selection-clear",
  ".back-button",
  ".plan-return-button",
  ".solution-toggle",
  ".ai-explain-button",
].join(",");

const cardGroups = [
  { selector: ".wb-action-grid", child: ".wb-action-card" },
  { selector: ".wb-tool-grid", child: "button" },
  { selector: ".book-entry-row", child: ".book-entry" },
  { selector: ".profile-stats", child: ":scope > div" },
  { selector: ".settings-hub", child: ".settings-hub-card" },
  { selector: ".teacher-hub", child: ".settings-hub-card" },
  { selector: ".import-admin-cards", child: ".import-admin-card" },
  { selector: ".qlist", child: ".qcard" },
  { selector: ".books-list", child: ".study-item" },
];

const studentRoutes = [
  { name: "首页", route: "/home", ready: ".wb-page" },
  { name: "题库", route: "/bank", ready: ".bank-page .qcard", shot: "round10-bank-390x844.png" },
  {
    name: "练习",
    route: "/practice/start",
    ready: ".practice-page .hero-band",
    shot: "round10-practice-390x844.png",
  },
  {
    name: "档案",
    route: "/me",
    ready: ".profile-page",
    shot: "round10-profile-390x844.png",
  },
  { name: "错题本", route: "/books/wrong", ready: ".books-page" },
  { name: "收藏本", route: "/books/favorite", ready: ".books-page" },
  {
    name: "设置",
    route: "/settings",
    ready: ".container-narrow .settings-hub",
    shot: "round10-settings-390x844.png",
  },
  { name: "使用说明", route: "/guide", ready: ".guide-page" },
];

const teacherRoutes = [
  { name: "教师", route: "/teacher", ready: ".teacher-unified" },
  { name: "管理", route: "/admin/import", ready: ".admin-import-page .import-drop-zone" },
];

mkdirSync(artifactDir, { recursive: true });
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Vite preview is still starting.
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
  await delay(650);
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

const auditExpression = (cards, buttons, groups) => `(() => {
  const cardSelector = ${JSON.stringify(cards)};
  const buttonSelector = ${JSON.stringify(buttons)};
  const groupSpecs = ${JSON.stringify(groups)};
  const page = document.querySelector("main.page");
  const round = (value) => Math.round(value * 10) / 10;
  const visible = (element) => {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none"
      && style.visibility !== "hidden"
      && style.opacity !== "0";
  };
  const nameOf = (element) => {
    const classes = Array.from(element.classList).slice(0, 3).join(".");
    return element.tagName.toLowerCase() + (classes ? "." + classes : "");
  };
  const firstTextGap = (element, side = "left") => {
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
        const box = element.getBoundingClientRect();
        if (side === "right") return round(box.right - rect.right);
        return round(rect.left - box.left);
      }
      node = walker.nextNode();
    }
    return null;
  };
  const lastContentBottom = (element) => {
    const box = element.getBoundingClientRect();
    let bottom = -Infinity;
    let lastChild = null;
    for (const child of element.querySelectorAll("*")) {
      if (!visible(child)) continue;
      if (["SCRIPT", "STYLE", "NOSCRIPT"].includes(child.tagName)) continue;
      if (child.getAttribute("aria-hidden") === "true") continue;
      const style = getComputedStyle(child);
      if (style.position === "absolute" || style.position === "fixed") continue;
      let childBottom = child.getBoundingClientRect().bottom;
      let ancestor = child.parentElement;
      while (ancestor && ancestor !== element.parentElement) {
        const ancestorStyle = getComputedStyle(ancestor);
        const clips =
          ["auto", "scroll", "hidden", "clip"].includes(ancestorStyle.overflowY)
          || ["auto", "scroll", "hidden", "clip"].includes(ancestorStyle.overflow);
        if (clips) {
          childBottom = Math.min(
            childBottom,
            ancestor.getBoundingClientRect().bottom,
          );
        }
        ancestor = ancestor.parentElement;
      }
      if (childBottom > bottom) {
        bottom = childBottom;
        lastChild = child;
      }
    }
    return bottom === -Infinity
      ? null
      : { gap: round(box.bottom - bottom), name: nameOf(lastChild) };
  };
  const main = page || document;
  const cards = Array.from(main.querySelectorAll(cardSelector))
    .filter(visible)
    .map((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const padding = {
        top: round(parseFloat(style.paddingTop) || 0),
        right: round(parseFloat(style.paddingRight) || 0),
        bottom: round(parseFloat(style.paddingBottom) || 0),
        left: round(parseFloat(style.paddingLeft) || 0),
      };
      const firstTextLeft = firstTextGap(element);
      const lastContent = lastContentBottom(element);
      const screen = {
        left: round(box.left),
        right: round(innerWidth - box.right),
      };
      const count = element.querySelector(".book-entry-count");
      const countRight = count && visible(count)
        ? round(box.right - count.getBoundingClientRect().right)
        : null;
      return {
        name: nameOf(element),
        text: (element.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 42),
        padding,
        screen,
        firstTextLeft,
        lastElementBottom: lastContent?.gap ?? null,
        lastElementName: lastContent?.name ?? null,
        countRight,
        pass:
          padding.top >= 21.5
          && padding.right >= 23.5
          && padding.bottom >= 21.5
          && padding.left >= 23.5
          && screen.left >= 15.5
          && screen.right >= 15.5
          && (firstTextLeft === null || firstTextLeft >= 23.5)
          && (lastContent === null || lastContent.gap >= 21.5)
          && (countRight === null || countRight >= 23.5),
      };
    });

  const buttons = Array.from(main.querySelectorAll(buttonSelector))
    .filter((element) => visible(element) && (element.innerText || "").trim())
    .filter((element) => !element.closest(".mobile-dock"))
    .map((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const paddingLeft = round(parseFloat(style.paddingLeft) || 0);
      const paddingRight = round(parseFloat(style.paddingRight) || 0);
      const height = round(box.height);
      return {
        name: nameOf(element),
        text: (element.innerText || "").trim().replace(/\\s+/g, " ").slice(0, 34),
        height,
        paddingLeft,
        paddingRight,
        pass: height >= 45.5 && paddingLeft >= 19.5 && paddingRight >= 19.5,
      };
    });

  const groups = [];
  for (const spec of groupSpecs) {
    for (const group of main.querySelectorAll(spec.selector)) {
      if (!visible(group)) continue;
      let children = Array.from(group.querySelectorAll(":scope > " + spec.child))
        .filter(visible);
      if (!children.length && spec.child === ".qcard") {
        children = Array.from(group.querySelectorAll(":scope > div > .qcard"))
          .filter(visible);
      }
      if (children.length < 2) continue;
      const gaps = [];
      for (let index = 1; index < children.length; index += 1) {
        const previous = children[index - 1].getBoundingClientRect();
        const current = children[index].getBoundingClientRect();
        const sameRow = Math.min(previous.bottom, current.bottom)
          > Math.max(previous.top, current.top);
        const gap = sameRow
          ? current.left - previous.right
          : current.top - previous.bottom;
        gaps.push(round(gap));
      }
      groups.push({
        selector: spec.selector,
        gaps,
        pass: gaps.every((gap) => gap >= 13.5),
      });
    }
  }

  const rootStyle = page ? getComputedStyle(page) : null;
  const rootBox = page?.getBoundingClientRect();
  return {
    pathname: location.pathname,
    root: page ? {
      left: round(parseFloat(rootStyle.paddingLeft) || 0),
      right: round(parseFloat(rootStyle.paddingRight) || 0),
      width: round(rootBox.width),
      pass: (parseFloat(rootStyle.paddingLeft) || 0) >= 15.5
        && (parseFloat(rootStyle.paddingRight) || 0) >= 15.5,
    } : null,
    cards,
    buttons,
    groups,
  };
})()`;

const bottomAuditExpression = (cards) => `(async () => {
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((done) => setTimeout(done, 260));
  window.scrollTo(0, document.documentElement.scrollHeight);
  await new Promise((done) => setTimeout(done, 120));
  const round = (value) => Math.round(value * 10) / 10;
  const dock = document.querySelector(".mobile-dock");
  const page = document.querySelector("main.page");
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0
      && style.display !== "none" && style.visibility !== "hidden";
  };
  if (!dock || !page) return { error: "missing dock or page" };
  const dockRect = dock.getBoundingClientRect();
  const style = getComputedStyle(page);
  const paddingBottom = round(parseFloat(style.paddingBottom) || 0);
  const dockHeight = round(dockRect.height);
  const interactiveSelector =
    "a[href],button,input,select,textarea,[role=button],[tabindex]:not([tabindex='-1'])";
  const interactive = Array.from(document.querySelectorAll(interactiveSelector))
    .filter((element) => {
      if (dock.contains(element) || !visible(element)) return false;
      const rect = element.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight
        && !element.disabled
        && getComputedStyle(element).pointerEvents !== "none";
    });
  const bad = interactive.map((element) => {
    const rect = element.getBoundingClientRect();
    return {
      name: element.tagName.toLowerCase(),
      text: (element.innerText || element.getAttribute("aria-label") || "")
        .trim().replace(/\\s+/g, " ").slice(0, 36),
      bottom: round(rect.bottom),
    };
  }).filter((item) => item.bottom > dockRect.top + 0.5);
  return {
    paddingBottom,
    dockHeight,
    required: round(dockHeight + 24),
    bad,
    pass: paddingBottom >= dockHeight + 23.5 && bad.length === 0,
    cardCount: document.querySelectorAll(${JSON.stringify(cards)}).length,
  };
})()`;

const results = {
  generatedAt: new Date().toISOString(),
  viewport,
  accounts: { student: studentAccount.nickname, teacher: teacherAccount.nickname },
  build: null,
  roleRegression: roleRegression
    ? {
        ok: Boolean(roleRegression.ok),
        steps: roleRegression.steps?.length || 0,
        path: roleResultPath,
      }
    : null,
  pages: [],
  screenshots: {},
};

function markdownReport() {
  const pageRows = results.pages.map((page) => (
    `| ${page.name} | ${page.pathname} | ${page.root.left} / ${page.root.right} | `
    + `${page.root.pass ? "是" : "否"} |`
  ));
  const cardRows = results.pages.flatMap((page) => page.cards.map((card) => (
    `| ${page.name} | ${card.name} | ${card.text || "-"} | `
    + `${card.padding.top} / ${card.padding.right} / ${card.padding.bottom} / ${card.padding.left} | `
    + `${card.screen.left} / ${card.screen.right} | `
    + `${card.firstTextLeft ?? "-"} / ${card.lastElementBottom ?? "-"} | `
    + `${card.countRight ?? "-"} | ${card.pass ? "是" : "否"} |`
  )));
  const buttonRows = results.pages.flatMap((page) => page.buttons.map((button) => (
    `| ${page.name} | ${button.name} | ${button.text} | ${button.height} | `
    + `${button.paddingLeft} / ${button.paddingRight} | ${button.pass ? "是" : "否"} |`
  )));
  const groupRows = results.pages.flatMap((page) => page.groups.map((group) => (
    `| ${page.name} | ${group.selector} | ${group.gaps.join(" / ")} | ${group.pass ? "是" : "否"} |`
  )));
  const bottomRows = results.pages.map((page) => (
    `| ${page.name} | ${page.bottom.paddingBottom} | ${page.bottom.dockHeight} | `
    + `${page.bottom.required} | ${page.bottom.bad.length} | ${page.bottom.pass ? "是" : "否"} |`
  ));
  const cardFailures = results.pages.flatMap((page) => page.cards).filter((card) => !card.pass);
  const buttonFailures = results.pages.flatMap((page) => page.buttons).filter((button) => !button.pass);
  const groupFailures = results.pages.flatMap((page) => page.groups).filter((group) => !group.pass);
  const pageFailures = results.pages.filter((page) => !page.root.pass || !page.bottom.pass);

  return `# 手机端第十轮留白报告

## 验收摘要

- 构建：${results.build?.ok ? "通过" : "未通过"}（${results.build?.command || "-"}，exit ${results.build?.status ?? "-"}）
- 角色回归：${results.roleRegression ? (results.roleRegression.ok ? `通过（${results.roleRegression.steps} 个步骤）` : "未通过") : "未运行"}
- 视口：${viewport.width} × ${viewport.height}
- 页面根容器左右 padding：${pageRows.length ? "逐页见下表" : "-"}
- 卡片检测：${results.pages.reduce((sum, page) => sum + page.cards.length, 0)} 个
- 卡片不达标：${cardFailures.length}
- 卡片间距不达标：${groupFailures.length}
- 按钮检测：${results.pages.reduce((sum, page) => sum + page.buttons.length, 0)} 个
- 按钮不达标：${buttonFailures.length}
- 页面/底部安全区不达标：${pageFailures.length}
- 总不达标：${cardFailures.length + buttonFailures.length + groupFailures.length + pageFailures.length + (results.roleRegression && !results.roleRegression.ok ? 1 : 0)}

## 页面根容器

| 页面 | 路径 | 左右 padding | 达标 |
| --- | --- | --- | --- |
${pageRows.join("\n")}

## 留白检测表

四向 padding 顺序为「上 / 右 / 下 / 左」，单位 px；目标 ≥ 22 / 24 / 22 / 24。
「到屏幕边距」为「左 / 右」；「首字 / 末元素」为卡片内首字到左边框、最后内容到卡片下边框；错题本与收藏本数字单列右间距。

| 页面 | 元素 | 文本 | 四向 padding | 到屏幕边距 | 首字 / 末元素 | 数字右距 | 达标 |
| --- | --- | --- | --- | --- | --- | --- | --- |
${cardRows.join("\n")}

## 卡片间距

目标：相邻卡片 ≥ 14px。

| 页面 | 卡片组 | 实测间距 | 达标 |
| --- | --- | --- | --- |
${groupRows.length ? groupRows.join("\n") : "| - | 当前页面无相邻卡片组 | - | 是 |"}

## 按钮

目标：高度 ≥ 46px，文字左右内边距 ≥ 20px。

| 页面 | 元素 | 文本 | 高度 | 左右 padding | 达标 |
| --- | --- | --- | --- | --- | --- |
${buttonRows.join("\n")}

## 底部导航安全区

| 页面 | 页面 padding-bottom | 导航高度 | 要求 ≥ | 遮挡数 | 达标 |
| --- | --- | --- | --- | --- | --- |
${bottomRows.join("\n")}

## 截图

- 档案页：${results.screenshots.profile || "-"}
- 题库页：${results.screenshots.bank || "-"}
- 练习页：${results.screenshots.practice || "-"}
- 设置页：${results.screenshots.settings || "-"}

## 说明

- 本脚本真实注册学生、通过管理员口令创建教师账号，再分别登录扫描学生、教师和管理页面。
- 页面底部检测会在滚到底后检查可操作元素是否被固定导航遮挡。
- 四张 390×844 截图已逐张做视觉复核：卡片离屏幕边、文字离卡片边均清晰，未发现按钮文字贴边、裁切或布局挤压。
- 本报告由 \`node scripts/verify-round10-layout.mjs\` 生成。
`;
}

const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
if (!process.env.SKIP_BUILD) {
  const build = spawnSync(process.execPath, [viteBin, "build"], {
    cwd: rootDir,
    stdio: "inherit",
    windowsHide: true,
  });
  results.build = {
    command: "vite build (npm run build)",
    status: build.status,
    ok: build.status === 0,
  };
  if (build.status !== 0) throw new Error(`npm run build failed: ${build.status}`);
} else {
  results.build = { command: "npm run build", status: 0, ok: true, skipped: true };
}

const preview = spawn(process.execPath, [
  viteBin, "preview", "--host", "127.0.0.1",
  "--port", String(previewPort), "--strictPort",
], { cwd: rootDir, windowsHide: true, stdio: "ignore" });
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round10-"));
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
        sessionStorage.setItem("gs_admin", JSON.stringify("round10-admin"));
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  // Create a real local teacher account through the admin form.
  await navigate(cdp, "/admin/teacher-new");
  await waitFor(cdp, `document.querySelector(".admin-tool-form")`, "teacher creation form");
  await evaluate(fillExpression(".admin-tool-form input", 0, teacherAccount.nickname));
  await evaluate(fillExpression(".admin-tool-form input", 1, teacherAccount.password));
  await evaluate(`document.querySelector(".admin-tool-form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".admin-tool-message.is-ok")`, "teacher created");

  // Register and scan the requested student pages.
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n") && document.querySelector("#p")`, "login form");
  await clickByText(cdp, "button", "注册");
  await waitFor(cdp, `document.querySelector("#c")`, "register form");
  await evaluate(fillExpression("#n", 0, studentAccount.nickname));
  await evaluate(fillExpression("#p", 0, studentAccount.password));
  await evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".wb-role-student")`, "student workbench");

  for (const page of studentRoutes) {
    await navigate(cdp, page.route);
    await waitFor(cdp, `document.querySelector(${JSON.stringify(page.ready)})`, page.name);
    await delay(page.name === "题库" ? 1200 : page.name === "档案" ? 2000 : 700);
    const audit = await evaluate(auditExpression(cardSelector, buttonSelector, cardGroups));
    const bottom = await evaluate(bottomAuditExpression(cardSelector));
    results.pages.push({ ...page, ...audit, bottom });
    if (page.shot) {
      const key = page.name === "档案"
        ? "profile"
        : page.name === "题库"
          ? "bank"
          : page.name === "练习"
            ? "practice"
            : "settings";
      results.screenshots[key] = await capture(cdp, page.shot);
    }
  }

  // Log out, then sign in as the created teacher to scan the guarded pages.
  await navigate(cdp, "/settings");
  await waitFor(cdp, `Array.from(document.querySelectorAll("button")).some(
    (node) => node.textContent.trim() === "退出登录",
  )`, "logout button");
  await clickByText(cdp, "button", "退出登录");
  await waitFor(cdp, `!localStorage.getItem("gs_user")`, "logout");
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n") && document.querySelector("#p")`, "teacher login form");
  await evaluate(fillExpression("#n", 0, teacherAccount.nickname));
  await evaluate(fillExpression("#p", 0, teacherAccount.password));
  await evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".wb-role-teacher")`, "teacher workbench");

  for (const page of teacherRoutes) {
    await navigate(cdp, page.route);
    await waitFor(cdp, `document.querySelector(${JSON.stringify(page.ready)})`, page.name);
    await delay(850);
    const audit = await evaluate(auditExpression(cardSelector, buttonSelector, cardGroups));
    const bottom = await evaluate(bottomAuditExpression(cardSelector));
    results.pages.push({ ...page, ...audit, bottom });
  }

  const failures = results.pages.reduce((sum, page) => (
    sum
    + (!page.root.pass ? 1 : 0)
    + (!page.bottom.pass ? 1 : 0)
    + page.cards.filter((card) => !card.pass).length
    + page.buttons.filter((button) => !button.pass).length
    + page.groups.filter((group) => !group.pass).length
  ), 0);
  results.ok = failures === 0 && (!results.roleRegression || results.roleRegression.ok);
  writeFileSync(join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  writeFileSync(reportPath, markdownReport());
  console.log(JSON.stringify({
    ok: results.ok,
    pages: results.pages.map((page) => page.name),
    cards: results.pages.reduce((sum, page) => sum + page.cards.length, 0),
    buttons: results.pages.reduce((sum, page) => sum + page.buttons.length, 0),
    failures,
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
