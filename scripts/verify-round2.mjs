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
const artifactDir = join(rootDir, ".qa", "round2");
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const appUrl = "http://127.0.0.1:4173/";
mkdirSync(artifactDir, { recursive: true });

const seed = JSON.parse(readFileSync(join(rootDir, "public", "seed-questions.json"), "utf8"));
const sampleIds = seed.slice(0, 3).map((question) => question.id);

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Preview is still starting.
    }
    await delay(120);
  }
  throw new Error("Vite preview did not start");
}

function waitForFile(path, timeoutMs = 20000) {
  return new Promise((resolveWait, reject) => {
    const startedAt = Date.now();
    const poll = () => {
      if (existsSync(path)) return resolveWait();
      if (Date.now() - startedAt > timeoutMs) return reject(new Error("DevToolsActivePort timeout"));
      setTimeout(poll, 60);
    };
    poll();
  });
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
  for (let attempt = 0; attempt < 160; attempt += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {
      // Chrome is still starting.
    }
    await delay(80);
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
  const responseStatuses = [];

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
    if (message.method === "Network.responseReceived") {
      const response = message.params.response;
      responseStatuses.push({ status: response.status, url: response.url, type: message.params.type });
    }
    const waiters = eventWaiters.get(message.method);
    if (waiters?.length) waiters.shift()(message.params);
  });

  const send = (method, params = {}) => new Promise((resolveSend, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveSend, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

  const waitEvent = (method, timeoutMs = 15000) => new Promise((resolveEvent, reject) => {
    const timer = setTimeout(() => reject(new Error(`${method} timeout`)), timeoutMs);
    if (!eventWaiters.has(method)) eventWaiters.set(method, []);
    eventWaiters.get(method).push((params) => {
      clearTimeout(timer);
      resolveEvent(params);
    });
  });

  const evaluate = async (expression) => {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    }
    return result.result.value;
  };

  return { socket, send, waitEvent, evaluate, responseStatuses };
}

async function waitFor(evaluate, expression, label, timeoutMs = 12000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      if (await evaluate(`Boolean(${expression})`)) return;
    } catch {
      // Navigation can briefly destroy the execution context.
    }
    await delay(80);
  }
  let snapshot = "";
  try {
    snapshot = await evaluate(`JSON.stringify({ url: location.href, title: document.title, body: document.body?.innerText?.slice(0, 500) })`);
  } catch {
    snapshot = "page unavailable";
  }
  throw new Error(`Timeout: ${label}\n${snapshot}`);
}

const preview = spawn(
  process.execPath,
  [
    join(rootDir, "node_modules", "vite", "bin", "vite.js"),
    "preview",
    "--host", "127.0.0.1",
    "--port", "4173",
    "--strictPort",
  ],
  { cwd: rootDir, windowsHide: true, stdio: "ignore" },
);

await waitForHttp(appUrl);

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-round2-"));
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
    "about:blank",
  ],
  { windowsHide: true, stdio: "ignore" },
);

let cdp;
try {
  await waitForFile(join(profileDir, "DevToolsActivePort"));
  const debugPort = readFileSync(join(profileDir, "DevToolsActivePort"), "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(debugPort);
  const { send, waitEvent, evaluate, responseStatuses } = cdp;

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Network.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `
      try { localStorage.setItem("gs_disclaimer_ok", new Date().toISOString()); } catch {}
      (() => {
        const originalRegister = navigator.serviceWorker?.register?.bind(navigator.serviceWorker);
        if (!originalRegister) return;
        navigator.serviceWorker.register = (...args) => {
          window.__swRegisterStartedAt = performance.now();
          return originalRegister(...args);
        };
      })();
    `,
  });
  await send("Network.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    platform: "Android",
    acceptLanguage: "zh-CN,zh;q=0.9",
  });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });

  const firstLoad = waitEvent("Page.loadEventFired");
  await send("Page.navigate", { url: appUrl });
  await firstLoad;
  await waitFor(evaluate, `document.querySelector(".bank-page")`, "bank page");

  const serviceWorker = await evaluate(`(async () => {
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    while (!window.__swRegisterStartedAt) await nextFrame();
    const startedAt = window.__swRegisterStartedAt;
    let registration = await navigator.serviceWorker.getRegistration();
    while (!registration) {
      await nextFrame();
      registration = await navigator.serviceWorker.getRegistration();
    }
    while (!registration.active || registration.active.state !== "activated") {
      if (performance.now() - startedAt > 8000) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
      registration = await navigator.serviceWorker.getRegistration();
    }
    while (!navigator.serviceWorker.controller) {
      if (performance.now() - startedAt > 8000) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return {
      elapsedMs: Math.round(performance.now() - startedAt),
      state: registration?.active?.state || registration?.installing?.state || registration?.waiting?.state || null,
      controller: Boolean(navigator.serviceWorker.controller),
      controlledUrl: navigator.serviceWorker.controller?.scriptURL || null,
      registrationCount: (await navigator.serviceWorker.getRegistrations()).length,
    };
  })()`);

  const firstSampleId = sampleIds[0];
  await evaluate(`location.hash = ${JSON.stringify(`/practice/${firstSampleId}`)}`);
  await waitFor(
    evaluate,
    `location.hash === ${JSON.stringify(`#/practice/${firstSampleId}`)} && document.querySelector(".stem-block .formula-host")`,
    "practice route",
  );
  await waitFor(evaluate, `navigator.serviceWorker.controller`, "controller before reload");
  responseStatuses.length = 0;
  const practiceReload = waitEvent("Page.loadEventFired");
  await send("Page.reload", { ignoreCache: false });
  await practiceReload;
  await waitFor(
    evaluate,
    `location.hash === ${JSON.stringify(`#/practice/${firstSampleId}`)} && document.querySelector(".stem-block .formula-host")`,
    "practice reload",
  );
  const reloadCheck = await evaluate(`({
    pathname: location.pathname,
    hash: location.hash,
    stemLength: document.querySelector(".stem-block")?.textContent.trim().length || 0,
    status: document.readyState,
  })`);
  await delay(250);
  const documentResponses = responseStatuses.filter((item) => item.type === "Document");

  const routeReloads = [{ hash: `#/practice/${firstSampleId}`, pathname: "/", statuses: documentResponses.map((item) => item.status) }];
  for (const route of ["/settings", "/books/wrong", "/me"]) {
    await evaluate(`location.hash = ${JSON.stringify(route)}`);
    await waitFor(evaluate, `location.hash === ${JSON.stringify(`#${route}`)} && document.querySelector(".page")`, `route ${route}`);
    await delay(80);
    responseStatuses.length = 0;
    const routeReload = waitEvent("Page.loadEventFired");
    await send("Page.reload", { ignoreCache: false });
    await routeReload;
    await waitFor(evaluate, `location.pathname === "/" && location.hash === ${JSON.stringify(`#${route}`)}`, `reload ${route}`);
    await delay(160);
    routeReloads.push({
      hash: `#${route}`,
      pathname: "/",
      statuses: responseStatuses.filter((item) => item.type === "Document").map((item) => item.status),
    });
  }

  await evaluate(`location.hash = "/"`);
  await waitFor(evaluate, `document.querySelector(".bank-actions-primary")`, "bank actions");
  await waitFor(evaluate, `document.querySelectorAll(".bank-mobile-filters .bank-filter-trigger").length === 2`, "mobile filters");

  const mobileBasics = await evaluate(`(() => {
    const actionButtons = Array.from(document.querySelectorAll(".bank-actions-primary button"));
    const allButtons = Array.from(document.querySelectorAll("button"));
    return {
      actionLabels: actionButtons.map((button) => button.textContent.replace(/\s+/g, " ").trim()),
      refreshButtons: allButtons.filter((button) => /刷新/.test(button.textContent)).map((button) => button.textContent.trim()),
      sourceRowCount: Array.from(document.querySelectorAll(".bank-side .side-title")).filter((node) => node.textContent.trim() === "来源").length,
      filterLabels: Array.from(document.querySelectorAll(".bank-filter-trigger")).map((button) => button.textContent.replace(/\s+/g, " ").trim()),
      horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    };
  })()`);

  const moreBefore = await evaluate(`(() => {
    const button = document.querySelector(".nav-more-btn");
    const beforeY = window.scrollY;
    button.click();
    return { beforeY, expanded: button.getAttribute("aria-expanded") };
  })()`);
  await waitFor(evaluate, `document.querySelector(".nav-dropdown")`, "more menu");
  await delay(80);
  const moreAfter = await evaluate(`(() => {
    const menu = document.querySelector(".nav-dropdown");
    const rect = menu.getBoundingClientRect();
    return {
      labels: Array.from(menu.querySelectorAll("a"), (link) => link.textContent.replace(/\s+/g, " ").trim()),
      visible: getComputedStyle(menu).display !== "none" && rect.height > 0,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      scrollY: window.scrollY,
    };
  })()`);
  await evaluate(`document.querySelector(".nav-more-btn").click()`);

  await evaluate(`document.querySelectorAll(".bank-filter-trigger")[0].click()`);
  await waitFor(evaluate, `document.querySelector(".bank-filter-modal")`, "chapter dialog");
  const chapterDialog = await evaluate(`({
    title: document.querySelector(".bank-filter-modal .modal-title")?.textContent,
    options: Array.from(document.querySelectorAll(".bank-chapter-options .bank-filter-option"), (button) => button.textContent.replace(/\s+/g, " ").trim()).slice(0, 5),
  })`);
  await evaluate(`document.querySelectorAll(".bank-chapter-options .bank-filter-option")[1].click()`);
  await waitFor(evaluate, `!document.querySelector(".bank-filter-modal")`, "chapter dialog close");
  const chapterApplied = await evaluate(`({
    hash: location.hash,
    trigger: document.querySelectorAll(".bank-filter-trigger")[0]?.textContent.replace(/\s+/g, " ").trim(),
  })`);

  await evaluate(`document.querySelectorAll(".bank-filter-trigger")[1].click()`);
  await waitFor(evaluate, `document.querySelector(".bank-filter-modal")`, "difficulty dialog");
  const difficultyDialog = await evaluate(`({
    title: document.querySelector(".bank-filter-modal .modal-title")?.textContent,
    rangeInputs: document.querySelectorAll('.bank-filter-modal input[type="range"]').length,
    presets: Array.from(document.querySelectorAll(".bank-quick-ranges .bank-filter-option"), (button) => button.textContent.trim()),
    levelButtons: document.querySelectorAll(".bank-level-options button").length,
  })`);
  await evaluate(`Array.from(document.querySelectorAll(".bank-quick-ranges .bank-filter-option")).find((button) => button.textContent.includes("L2–L3")).click()`);
  await waitFor(evaluate, `!document.querySelector(".bank-filter-modal")`, "difficulty dialog close");
  const difficultyApplied = await evaluate(`({
    hash: location.hash,
    trigger: document.querySelectorAll(".bank-filter-trigger")[1]?.textContent.replace(/\s+/g, " ").trim(),
  })`);

  await evaluate(`scrollTo(0, 0)`);
  const mobileShot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const mobileScreenshot = join(artifactDir, "bank-375.png");
  writeFileSync(mobileScreenshot, Buffer.from(mobileShot.data, "base64"));

  await send("Network.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    platform: "Win32",
    acceptLanguage: "zh-CN,zh;q=0.9",
  });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 1280,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  await evaluate(`location.hash = "/"`);
  await waitFor(evaluate, `document.querySelector(".bank-page")`, "desktop bank");
  await delay(150);
  const desktopShot = await send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false });
  const desktopScreenshot = join(artifactDir, "bank-1280.png");
  writeFileSync(desktopScreenshot, Buffer.from(desktopShot.data, "base64"));
  const desktopCheck = await evaluate(`({
    width: innerWidth,
    shellWidth: document.querySelector(".shell")?.getBoundingClientRect().width,
    mobileFiltersVisible: getComputedStyle(document.querySelector(".bank-mobile-filters")).display !== "none",
    sideVisible: getComputedStyle(document.querySelector(".bank-side")).display !== "none",
    actionLabels: Array.from(document.querySelectorAll(".bank-actions-primary button"), (button) => button.textContent.trim()),
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  })`);

  await send("Network.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.54.2800(0x28003636) WeChat/arm64 Weixin Android Tablet NetType/WIFI Language/zh_CN",
    platform: "Android",
    acceptLanguage: "zh-CN,zh;q=0.9",
  });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 844,
    deviceScaleFactor: 1,
    mobile: true,
  });
  const wechatLoad = waitEvent("Page.loadEventFired");
  await send("Page.reload", { ignoreCache: false });
  await wechatLoad;
  await waitFor(evaluate, `document.querySelector(".install-wechat-inline")`, "WeChat install hint");
  const wechatInline = await evaluate(`document.querySelector(".install-wechat-inline")?.textContent.trim()`);
  await evaluate(`document.querySelector(".install-app-button").click()`);
  await waitFor(evaluate, `document.querySelector(".install-wechat-guide")`, "WeChat guide");
  const wechatGuide = await evaluate(`({
    alert: document.querySelector(".install-wechat-alert")?.textContent.replace(/\s+/g, " ").trim(),
    url: document.querySelector("#wechat-current-url")?.value,
    copyButton: document.querySelector(".install-url-row button")?.textContent.trim(),
  })`);
  await evaluate(`document.querySelector(".modal-close")?.click()`);

  await send("Network.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    platform: "Android",
    acceptLanguage: "zh-CN,zh;q=0.9",
  });
  await evaluate(`(() => {
    localStorage.setItem("gs_practice", JSON.stringify({
      ids: ${JSON.stringify(sampleIds)},
      index: 0,
      done: true,
      source: "第二轮自动验收"
    }));
    location.hash = "/practice/__done";
  })()`);
  await waitFor(evaluate, `document.querySelector(".practice-page")`, "done page");
  await waitFor(evaluate, `Array.from(document.querySelectorAll("button")).some((button) => button.textContent.includes("导出这一单 PDF"))`, "export button");
  await evaluate(`Array.from(document.querySelectorAll("button")).find((button) => button.textContent.includes("导出这一单 PDF")).click()`);
  await waitFor(evaluate, `Array.from(document.querySelectorAll("button")).some((button) => button.textContent.includes("生成 PDF"))`, "export dialog");
  await evaluate(`(() => {
    window.__round2PrintCalls = 0;
    window.print = () => { window.__round2PrintCalls += 1; };
    Array.from(document.querySelectorAll("button")).find((button) => button.textContent.includes("生成 PDF")).click();
  })()`);
  await waitFor(evaluate, `document.querySelector(".local-print-sheet")`, "local print sheet");
  await delay(180);
  const printContent = await evaluate(`({
    printCalls: window.__round2PrintCalls,
    title: document.querySelector(".local-print-header h1")?.textContent,
    headerText: document.querySelector(".local-print-header")?.textContent.replace(/\s+/g, " ").trim(),
    itemCount: document.querySelectorAll(".local-print-item").length,
    formulaCount: document.querySelectorAll(".local-print-stem .katex").length,
    answerSpaceCount: document.querySelectorAll(".local-print-answer-space").length,
    firstStem: document.querySelector(".local-print-stem")?.textContent.replace(/\s+/g, " ").trim().slice(0, 180),
  })`);
  await send("Emulation.setEmulatedMedia", { media: "print" });
  const printChecks = await evaluate(`(() => {
    const style = (selector) => getComputedStyle(document.querySelector(selector));
    return {
      shellDisplay: style(".shell").display,
      sheetDisplay: style(".local-print-sheet").display,
      titleColor: style(".local-print-header h1").color,
      answerHeight: document.querySelector(".local-print-answer-space")?.getBoundingClientRect().height || 0,
    };
  })()`);
  const pdfResult = await send("Page.printToPDF", {
    printBackground: true,
    preferCSSPageSize: true,
    displayHeaderFooter: false,
  });
  const pdfPath = join(artifactDir, "round2-practice.pdf");
  writeFileSync(pdfPath, Buffer.from(pdfResult.data, "base64"));
  await send("Emulation.setEmulatedMedia", { media: "screen" });

  const report = {
    build: "npm.cmd run build passed",
    serviceWorker,
    reloadCheck,
    documentResponses,
    routeReloads,
    mobileBasics,
    moreMenu: { before: moreBefore, after: moreAfter },
    chapterDialog,
    chapterApplied,
    difficultyDialog,
    difficultyApplied,
    desktopCheck,
    wechat: { inline: wechatInline, guide: wechatGuide },
    print: { content: printContent, checks: printChecks },
    screenshots: { mobileScreenshot, desktopScreenshot, pdfPath },
  };
  writeFileSync(join(artifactDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify(report, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (resolvedProfile.startsWith(resolve(tmpdir())) && resolvedProfile.includes("gaoshu-round2-")) {
    rmSync(resolvedProfile, { recursive: true, force: true });
  }
}
