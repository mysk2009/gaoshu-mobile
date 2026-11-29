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
const artifactDir = join(rootDir, ".qa", "mobile-round3");
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4175);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const timeoutMs = 24000;
const routes = [
  "/home",
  "/bank",
  "/practice/start",
  "/diagnostic",
  "/me",
  "/books/wrong",
  "/books/favorite",
  "/settings",
  "/guide",
  "/login",
  "/about",
  "/teacher",
  "/teacher/class",
  "/teacher/review",
  "/teacher/reports",
  "/teacher/publish",
  "/teacher/roster",
  "/admin/import",
  "/admin/publish",
  "/admin/review",
  "/admin/token",
  "/admin/teacher-new",
  "/admin/question-new",
];
const seed = JSON.parse(readFileSync(join(rootDir, "public", "seed-questions.json"), "utf8"));
const sampleIds = seed.slice(0, 3).map((question) => question.id);

mkdirSync(artifactDir, { recursive: true });

function wait(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

async function waitForHttp(url, limit = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < limit) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Preview is still starting.
    }
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, limit = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < limit) {
    if (existsSync(path)) return;
    await wait(100);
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
  for (let index = 0; index < 200; index += 1) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
      (response) => response.json(),
    );
    target = targets.find((item) => item.type === "page");
    if (target) break;
    await wait(100);
  }
  if (!target) throw new Error("No Chrome page target");

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, reject) => {
    socket.addEventListener("open", resolveOpen, { once: true });
    socket.addEventListener("error", reject, { once: true });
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
    return new Promise((resolveSend, reject) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolveSend, reject });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function waitForEvent(method, limit = timeoutMs) {
    return new Promise((resolveEvent, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${method}`)),
        limit,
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

async function navigate(cdp, path) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(path, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await wait(450);
}

async function waitFor(cdp, expression, label, limit = timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < limit) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function setMobile(cdp, {
  width = 375,
  height = 900,
  userAgent = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
  platform = "Linux armv8l",
} = {}) {
  await cdp.send("Emulation.setUserAgentOverride", { userAgent, platform });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });
}

async function captureFullPage(cdp, path) {
  const metrics = await cdp.send("Page.getLayoutMetrics");
  const size = metrics.cssContentSize;
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: true,
    clip: {
      x: 0,
      y: 0,
      width: Math.ceil(size.width),
      height: Math.ceil(size.height),
      scale: 1,
    },
  });
  writeFileSync(path, Buffer.from(shot.data, "base64"));
}

const measurePageExpression = `(() => {
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity) > 0
      && rect.width > 2
      && rect.height > 2;
  };

  const textRect = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const rects = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.nodeValue.trim()) continue;
      const parent = node.parentElement;
      if (!parent || !visible(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      let rect = range.getBoundingClientRect();
      let ancestor = parent;
      while (ancestor && ancestor !== element.parentElement) {
        const style = getComputedStyle(ancestor);
        if (["hidden", "auto", "scroll"].includes(style.overflow)
          || ["hidden", "auto", "scroll"].includes(style.overflowX)
          || ["hidden", "auto", "scroll"].includes(style.overflowY)) {
          const clip = ancestor.getBoundingClientRect();
          const left = Math.max(rect.left, clip.left);
          const right = Math.min(rect.right, clip.right);
          const top = Math.max(rect.top, clip.top);
          const bottom = Math.min(rect.bottom, clip.bottom);
          if (right <= left || bottom <= top) {
            rect = null;
            break;
          }
          rect = { left, right, top, bottom, width: right - left, height: bottom - top };
        }
        ancestor = ancestor.parentElement;
      }
      if (rect && rect.width > 0 && rect.height > 0) rects.push(rect);
    }
    if (!rects.length) return null;
    return {
      left: Math.min(...rects.map((rect) => rect.left)),
      top: Math.min(...rects.map((rect) => rect.top)),
      right: Math.max(...rects.map((rect) => rect.right)),
      bottom: Math.max(...rects.map((rect) => rect.bottom)),
    };
  };

  const selectors = [
    ".global-install-banner .install-app-button",
    ".btn",
    "button",
    "[role=button]",
    ".wb-action-card",
    ".wb-tool-grid button",
    ".wb-study-summary > div",
    ".mobile-dock-link",
    ".panel",
    ".card",
    ".qcard",
    ".question-card",
    ".state-card",
    ".settings-hub-card",
    ".chip",
    ".tag",
    ".guide-install-method",
  ];
  const elements = [...new Set(selectors.flatMap((selector) => (
    [...document.querySelectorAll(selector)]
  )))].filter((element) => visible(element) && element.textContent.trim());

  const measurements = [];
  for (const element of elements) {
    const text = textRect(element);
    if (!text) continue;
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const borderLeft = parseFloat(style.borderLeftWidth) || 0;
    const borderRight = parseFloat(style.borderRightWidth) || 0;
    const borderTop = parseFloat(style.borderTopWidth) || 0;
    const borderBottom = parseFloat(style.borderBottomWidth) || 0;
    const category = element.matches("button, [role=button], .btn, .mobile-dock-link")
      ? "button"
      : element.matches(".chip, .tag, [class*=badge]")
        ? "label"
        : element.matches(".wb-study-summary > div, .stat-row > div")
          ? "data"
          : "card";
    measurements.push({
      category,
      selector: element.matches("button") ? "button" : (element.className || element.tagName),
      text: element.textContent.replace(/\\s+/g, " ").trim().slice(0, 64),
      left: +(text.left - rect.left - borderLeft).toFixed(2),
      right: +(rect.right - borderRight - text.right).toFixed(2),
      top: +(text.top - rect.top - borderTop).toFixed(2),
      bottom: +(rect.bottom - borderBottom - text.bottom).toFixed(2),
    });
  }

  const visibleInfiniteAnimations = [...document.querySelectorAll("*")]
    .filter(visible)
    .map((element) => {
      const style = getComputedStyle(element);
      return {
        animationName: style.animationName,
        animationIterationCount: style.animationIterationCount,
        animationPlayState: style.animationPlayState,
        filter: style.filter,
        backdropFilter: style.backdropFilter,
      };
    })
    .filter((item) => (
      item.animationName !== "none"
      && item.animationIterationCount.includes("infinite")
      && item.animationPlayState === "running"
    ));

  const visibleLargeFilters = [...document.querySelectorAll("*")]
    .filter(visible)
    .filter((element) => {
      const style = getComputedStyle(element);
      const filterHasBlur = /blur\\((?!0(?:px)?\\))/.test(style.filter || "");
      const backdropHasBlur = /blur\\(/.test(style.backdropFilter || "");
      return filterHasBlur || backdropHasBlur;
    })
    .map((element) => ({
      element: element.tagName,
      className: String(element.className || "").slice(0, 100),
      filter: getComputedStyle(element).filter,
      backdropFilter: getComputedStyle(element).backdropFilter,
    }));

  const clippedText = elements
    .filter((element) => {
      const style = getComputedStyle(element);
      return style.overflowX === "hidden"
        && style.textOverflow !== "ellipsis"
        && element.scrollWidth > element.clientWidth + 1;
    })
    .map((element) => element.textContent.replace(/\\s+/g, " ").trim().slice(0, 64));

  const allGaps = measurements.flatMap((item) => [
    item.left, item.right, item.top, item.bottom,
  ]);
  const minByCategory = {};
  for (const category of ["button", "label", "data", "card"]) {
    const rows = measurements.filter((item) => item.category === category);
    minByCategory[category] = rows.length
      ? {
          count: rows.length,
          min: Math.min(...rows.flatMap((item) => [
            item.left, item.right, item.top, item.bottom,
          ])),
        }
      : { count: 0, min: null };
  }

  return {
    path: location.pathname,
    viewportWidth: innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
    measureCount: measurements.length,
    minGap: Math.min(...allGaps),
    minHorizontalGap: Math.min(...measurements.flatMap((item) => [item.left, item.right])),
    minByCategory,
    underEight: measurements.filter((item) => (
      item.left < 8 || item.right < 8 || item.top < 8 || item.bottom < 8
    )),
    buttonHorizontalGaps: measurements
      .filter((item) => item.selector === "button")
      .map((item) => Math.min(item.left, item.right)),
    visibleInfiniteAnimations,
    visibleLargeFilters,
    clippedText,
    measurements,
  };
})()`;

const preview = spawn(
  process.execPath,
  [
    join(rootDir, "node_modules", "vite", "bin", "vite.js"),
    "preview",
    "--host",
    "127.0.0.1",
    "--port",
    String(previewPort),
    "--strictPort",
  ],
  { cwd: rootDir, windowsHide: true, stdio: "ignore" },
);

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round3-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-software-rasterizer",
    "--disable-dev-shm-usage",
    "--disable-gpu-compositing",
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
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
      } catch {}
    })();`,
  });

  await setMobile(cdp);
  const pages = [];
  for (const route of routes) {
    await navigate(cdp, route);
    await wait(300);
    const metrics = await evaluate(measurePageExpression);
    const filename = `${route === "/" ? "root" : route.slice(1).replaceAll("/", "-")}-375.png`;
    await captureFullPage(cdp, join(artifactDir, filename));
    pages.push({ ...metrics, screenshot: filename });
  }

  await evaluate(`localStorage.setItem("gs_user", JSON.stringify({
    user_id: "round3-qa-student",
    nickname: "测试学生",
    role: "student",
    token: "round3-qa-token"
  }))`);
  await setMobile(cdp);
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".wb-study-summary")`, "student data grid");
  const studentData = await evaluate(measurePageExpression);
  await captureFullPage(cdp, join(artifactDir, "home-student-data-375.png"));
  await evaluate(`localStorage.removeItem("gs_user")`);

  await setMobile(cdp);
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".global-install-banner .install-app-button")`, "Android install entry");
  const installPosition = await evaluate(`(() => {
    const rect = document.querySelector(".global-install-banner .install-app-button").getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, viewportHeight: innerHeight };
  })()`);
  const android = await evaluate(`(async () => {
    window.__installPromptCalls = 0;
    const event = new Event("beforeinstallprompt", { cancelable: true });
    event.prompt = async () => { window.__installPromptCalls += 1; };
    event.userChoice = Promise.resolve({ outcome: "dismissed" });
    window.dispatchEvent(event);
    await new Promise((done) => setTimeout(done, 80));
    document.querySelector(".global-install-banner .install-app-button").click();
    await new Promise((done) => setTimeout(done, 80));
    return {
      promptCalls: window.__installPromptCalls,
      guideVisible: Boolean(document.querySelector(".install-guide")),
    };
  })()`);
  await captureFullPage(cdp, join(artifactDir, "home-install-375.png"));

  const noPromptScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const originalAdd = window.addEventListener.bind(window);
      window.addEventListener = (type, listener, options) => {
        if (type === "beforeinstallprompt") return;
        return originalAdd(type, listener, options);
      };
    })();`,
  });

  await setMobile(cdp, {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
  });
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".global-install-banner .install-app-button")`, "iOS install entry");
  await evaluate(`document.querySelector(".global-install-banner .install-app-button").click()`);
  await waitFor(cdp, `document.querySelector(".install-guide")`, "iOS install guide");
  const ios = await evaluate(`(() => ({
    title: document.querySelector("[role=dialog] h2, [role=dialog] h3, .modal h2, .modal h3")?.textContent.trim() || null,
    guide: document.querySelector(".install-guide").textContent.replace(/\\s+/g, " ").trim(),
    entryVisible: Boolean(document.querySelector(".global-install-banner .install-app-button")),
  }))()`);
  await captureFullPage(cdp, join(artifactDir, "install-ios-guide-375.png"));

  await send("Page.removeScriptToEvaluateOnNewDocument", {
    identifier: noPromptScript.identifier,
  });

  await setMobile(cdp, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.54.2800(0x28003636) WeChat/arm64 Weixin NetType/WIFI Language/zh_CN",
    platform: "Linux armv8l",
  });
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".global-install-banner .install-app-button")`, "WeChat install entry");
  await evaluate(`document.querySelector(".global-install-banner .install-app-button").click()`);
  await waitFor(cdp, `document.querySelector(".install-wechat-guide")`, "WeChat browser guide");
  const wechat = await evaluate(`(() => ({
    alert: document.querySelector(".install-wechat-alert")?.textContent.replace(/\\s+/g, " ").trim(),
    url: document.querySelector("#install-current-url")?.value,
    copyButton: document.querySelector(".install-url-row button")?.textContent.trim(),
  }))()`);
  await captureFullPage(cdp, join(artifactDir, "install-wechat-guide-375.png"));

  await setMobile(cdp, {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 MQQBrowser/14.8 Mobile QQ/9.0",
    platform: "Linux armv8l",
  });
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".global-install-banner .install-app-button")`, "QQ install entry");
  await evaluate(`document.querySelector(".global-install-banner .install-app-button").click()`);
  await waitFor(cdp, `document.querySelector(".install-wechat-guide")`, "QQ browser guide");
  const qq = await evaluate(`({
    alert: document.querySelector(".install-wechat-alert")?.textContent.replace(/\\s+/g, " ").trim() || null,
    url: document.querySelector("#install-current-url")?.value || null
  })`);

  const standaloneScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator, "standalone", { configurable: true, value: true });`,
  });
  await navigate(cdp, "/home");
  await wait(350);
  const standaloneEntryVisible = await evaluate(
    `Boolean(document.querySelector(".global-install-banner .install-app-button"))`,
  );
  await send("Page.removeScriptToEvaluateOnNewDocument", {
    identifier: standaloneScript.identifier,
  });

  const motion = await evaluate(`(() => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && rect.width > 0 && rect.height > 0;
    };
    return [...document.querySelectorAll("*")]
      .filter(visible)
      .map((element) => {
        const style = getComputedStyle(element);
        return {
          className: String(element.className || "").slice(0, 100),
          animationName: style.animationName,
          animationIterationCount: style.animationIterationCount,
          animationPlayState: style.animationPlayState,
        };
      })
      .filter((item) => (
        item.animationName !== "none"
        && item.animationIterationCount.includes("infinite")
        && item.animationPlayState === "running"
      ));
  })()`);

  await send("Performance.enable");
  const performanceBefore = await send("Performance.getMetrics");
  await wait(1200);
  const performanceAfter = await send("Performance.getMetrics");
  const metricsObject = (result) => Object.fromEntries(
    result.metrics.map((entry) => [entry.name, entry.value]),
  );
  const perfBefore = metricsObject(performanceBefore);
  const perfAfter = metricsObject(performanceAfter);
  const performance = {
    taskDurationDelta: Number(((perfAfter.TaskDuration || 0) - (perfBefore.TaskDuration || 0)).toFixed(4)),
    scriptDurationDelta: Number(((perfAfter.ScriptDuration || 0) - (perfBefore.ScriptDuration || 0)).toFixed(4)),
    layoutCountDelta: (perfAfter.LayoutCount || 0) - (perfBefore.LayoutCount || 0),
    recalcStyleCountDelta: (perfAfter.RecalcStyleCount || 0) - (perfBefore.RecalcStyleCount || 0),
  };

  await send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-reduced-motion", value: "reduce" }],
  });
  await navigate(cdp, "/home");
  const reducedMotion = await evaluate(`(() => {
    const sample = [".page > .container", ".wb-app-hero", ".global-install-banner"];
    return {
      matches: matchMedia("(prefers-reduced-motion: reduce)").matches,
      runningAnimations: document.getAnimations().filter((animation) => animation.playState === "running").length,
      samples: sample.map((selector) => {
        const element = document.querySelector(selector);
        return {
          selector,
          animationName: element ? getComputedStyle(element).animationName : null,
          transitionDuration: element ? getComputedStyle(element).transitionDuration : null,
        };
      }),
    };
  })()`);
  await send("Emulation.setEmulatedMedia", { features: [] });

  await setMobile(cdp);
  await navigate(cdp, "/bank");
  await waitFor(cdp, `document.querySelector(".bank-page")`, "bank before offline test");
  const serviceWorker = await evaluate(`(async () => {
    const registration = await navigator.serviceWorker.ready;
    for (let index = 0; index < 120 && !navigator.serviceWorker.controller; index += 1) {
      await new Promise((done) => setTimeout(done, 50));
    }
    return {
      activeState: registration.active?.state || null,
      controlled: Boolean(navigator.serviceWorker.controller),
      scriptURL: registration.active?.scriptURL || null,
      cacheNames: await caches.keys(),
    };
  })()`);
  await wait(800);
  await send("Network.enable");
  await send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const offlineLoaded = cdp.waitForEvent("Page.loadEventFired", 20000);
  await send("Page.reload", { ignoreCache: false });
  await offlineLoaded;
  await waitFor(cdp, `document.querySelector(".bank-page")`, "offline bank page", 20000);
  await wait(1200);
  const offline = await evaluate(`({
    online: navigator.onLine,
    controlled: Boolean(navigator.serviceWorker.controller),
    heading: document.querySelector(".bank-hero-copy h1")?.textContent.trim() || null,
    questionCards: document.querySelectorAll(".qcard").length,
    sourceRows: document.querySelectorAll(".bank-chapter-row, .side-tree-panel .tree-child").length
  })`);
  await send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 0,
    downloadThroughput: -1,
    uploadThroughput: -1,
  });

  await navigate(cdp, "/settings");
  await waitFor(cdp, `document.querySelector(".settings-hub")`, "settings hub");
  await evaluate(`Array.from(document.querySelectorAll(".settings-hub-card"))
    .find((button) => button.textContent.includes("提交给老师"))?.click()`);
  await waitFor(cdp, `document.querySelector(".sync-submit-card")`, "sync panel");
  const sync = await evaluate(`({
    panel: Boolean(document.querySelector(".sync-submit-card")),
    fields: document.querySelectorAll(".sync-submit-card input").length,
    hasSubmitAction: Array.from(document.querySelectorAll(".sync-submit-card button"))
      .some((button) => /提交|保存/.test(button.textContent)),
    labels: Array.from(document.querySelectorAll(".sync-submit-card input"))
      .map((input) => input.placeholder).filter(Boolean)
  })`);
  await evaluate(`document.querySelector(".modal-close")?.click()`);

  await evaluate(`localStorage.setItem("gs_llm", JSON.stringify({
    key: "round3-regression-key",
    base: "https://api.deepseek.com",
    model: "deepseek-chat"
  }));
  localStorage.setItem("gs_practice", JSON.stringify({
    ids: ${JSON.stringify(sampleIds.slice(0, 1))},
    index: 0,
    done: false,
    source: "round3-ai-regression"
  }))`);
  await navigate(cdp, `/practice/${sampleIds[0]}`);
  await waitFor(cdp, `document.querySelector(".practice-page")`, "practice question page");
  await evaluate(`Array.from(document.querySelectorAll("button"))
    .find((button) => button.textContent.includes("对答案"))?.click()`);
  await waitFor(cdp, `Array.from(document.querySelectorAll("button"))
    .some((button) => button.textContent.includes("做对了"))`, "manual verdict");
  await evaluate(`Array.from(document.querySelectorAll("button"))
    .find((button) => button.textContent.includes("做对了"))?.click()`);
  await waitFor(cdp, `document.querySelector(".ai-panel")`, "AI panel");
  await evaluate(`Array.from(document.querySelectorAll(".ai-panel button"))
    .find((button) => button.textContent.includes("思路"))?.click()`);
  await waitFor(cdp, `(document.querySelector(".ai-panel .ai-bubble")?.textContent.trim().length || 0) > 10`, "AI result");
  const ai = await evaluate(`({
    panel: Boolean(document.querySelector(".ai-panel")),
    heading: document.querySelector(".ai-panel .h3")?.textContent.trim() || null,
    actions: Array.from(document.querySelectorAll(".ai-panel button"))
      .map((button) => button.textContent.replace(/\\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 8),
    askInput: Boolean(document.querySelector(".ai-panel input.input")),
    resultLength: document.querySelector(".ai-panel .ai-bubble")?.textContent.trim().length || 0
  })`);
  await evaluate(`localStorage.removeItem("gs_llm")`);

  await evaluate(`localStorage.setItem("gs_practice", JSON.stringify({
    ids: ${JSON.stringify(sampleIds)},
    index: 0,
    done: true,
    source: "round3-pdf-regression"
  }))`);
  await navigate(cdp, "/practice/__done");
  await waitFor(cdp, `document.querySelector(".practice-page")`, "practice done page");
  await evaluate(`Array.from(document.querySelectorAll("button"))
    .find((button) => button.textContent.includes("导出这一单 PDF"))?.click()`);
  await waitFor(cdp, `Array.from(document.querySelectorAll("button"))
    .some((button) => button.textContent.includes("生成 PDF"))`, "export dialog");
  await evaluate(`(() => {
    window.__round3PrintCalls = 0;
    window.print = () => { window.__round3PrintCalls += 1; };
    Array.from(document.querySelectorAll("button"))
      .find((button) => button.textContent.includes("生成 PDF"))?.click();
  })()`);
  await waitFor(cdp, `document.querySelector(".local-print-sheet")`, "local print sheet");
  await wait(200);
  const pdfContent = await evaluate(`({
    printCalls: window.__round3PrintCalls,
    title: document.querySelector(".local-print-header h1")?.textContent.trim() || null,
    itemCount: document.querySelectorAll(".local-print-item").length,
    formulaCount: document.querySelectorAll(".local-print-stem .katex").length,
    answerSpaceCount: document.querySelectorAll(".local-print-answer-space").length
  })`);
  await send("Emulation.setEmulatedMedia", { media: "print" });
  const pdfResult = await send("Page.printToPDF", {
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
  });
  const pdfPath = join(artifactDir, "round3-practice.pdf");
  writeFileSync(pdfPath, Buffer.from(pdfResult.data, "base64"));
  await send("Emulation.setEmulatedMedia", { media: "screen" });

  const output = {
    generatedAt: new Date().toISOString(),
    pages,
    studentData: {
      ...studentData,
      screenshot: "home-student-data-375.png",
    },
    install: {
      android,
      installPosition,
      ios,
      wechat,
      qq,
      standaloneEntryVisible,
    },
    motion: {
      visibleRunningInfiniteAnimations: motion,
      reducedMotion,
    },
    performance,
    regression: {
      serviceWorker,
      offline,
      sync,
      ai,
      pdf: {
        ...pdfContent,
        path: pdfPath,
      },
    },
  };
  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(output, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify({
    pages: output.pages.map((page) => ({
      screenshot: page.screenshot,
      measureCount: page.measureCount,
      minGap: page.minGap,
      minHorizontalGap: page.minHorizontalGap,
      underEightCount: page.underEight.length,
      minByCategory: page.minByCategory,
      documentWidth: page.documentWidth,
      visibleInfiniteAnimations: page.visibleInfiniteAnimations.length,
      visibleLargeFilters: page.visibleLargeFilters.length,
      clippedText: page.clippedText.length,
    })),
    studentData: {
      screenshot: output.studentData.screenshot,
      measureCount: output.studentData.measureCount,
      minGap: output.studentData.minGap,
      minByCategory: output.studentData.minByCategory,
      underEightCount: output.studentData.underEight.length,
      documentWidth: output.studentData.documentWidth,
    },
    install: output.install,
    motion: output.motion,
    performance: output.performance,
    regression: output.regression,
  }, null, 2));
  stopProcess(chrome);
  stopProcess(preview);
  try {
    cdp.socket.close();
    await wait(250);
    rmSync(resolve(profileDir), {
      recursive: true,
      force: true,
      maxRetries: 2,
      retryDelay: 100,
    });
  } catch {
    // Chrome can retain Crashpad files briefly after it exits.
  }
  process.exit(0);
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-mobile-round3-")
  ) {
    try {
      await wait(300);
      rmSync(resolvedProfile, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 150,
      });
    } catch {
      // Chrome can retain Crashpad files briefly after it exits.
    }
  }
}
