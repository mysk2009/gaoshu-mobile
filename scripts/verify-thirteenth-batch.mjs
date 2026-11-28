import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const phase = process.env.QA_PHASE || "after";
const artifactDir = join(rootDir, ".qa", "thirteenth-batch", phase);
const chromePath = process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4173);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const seed = JSON.parse(readFileSync(join(rootDir, "public", "seed-questions.json"), "utf8"));
const firstQuestion = seed[0];
const practiceIds = seed.slice(0, 3).map((question) => question.id);
mkdirSync(artifactDir, { recursive: true });

const wait = (ms) => new Promise((done) => setTimeout(done, ms));
function stopProcess(child) {
  if (!child?.pid) return;
  if (process.platform === "win32") {
    spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
}
async function waitForHttp(url, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}
async function waitForFile(path, timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (existsSync(path)) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${path}`);
}
async function connectCdp(port) {
  let target;
  for (let index = 0; index < 200; index += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) => response.json());
      target = targets.find((item) => item.type === "page" && item.url.includes(`:${previewPort}`));
      if (target) break;
    } catch {}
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
  const send = (method, params = {}) => new Promise((resolveSend, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveSend, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const waitForEvent = (method, timeoutMs = 15000) => new Promise((resolveEvent, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${method}`)), timeoutMs);
    if (!eventWaiters.has(method)) eventWaiters.set(method, []);
    eventWaiters.get(method).push({ resolve: (params) => { clearTimeout(timer); resolveEvent(params); } });
  });
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description || response.exceptionDetails.text);
    return response.result.value;
  };
  return { socket, send, evaluate, waitForEvent };
}
async function setViewport(cdp, width) {
  const height = width >= 1000 ? 900 : 980;
  const mobile = width < 600;
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: mobile
      ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"
      : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    platform: mobile ? "Linux armv8l" : "Win32",
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: mobile, maxTouchPoints: mobile ? 5 : 1 });
  await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
}
async function navigate(cdp, path) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(path, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await wait(450);
}
async function waitFor(cdp, expression, label, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function screenshot(cdp, path) {
  const shot = await cdp.send("Page.captureScreenshot", { format: "png", captureBeyondViewport: false, fromSurface: true });
  writeFileSync(path, Buffer.from(shot.data, "base64"));
}
async function dismissDisclaimer(cdp) {
  await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".modal .btn-primary"))
      .find((item) => item.textContent.includes("我已阅读并同意"));
    button?.click();
  })()`);
  await wait(120);
}
async function collectMetrics(cdp) {
  return cdp.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll("button, a.btn")).filter((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" && box.width > 0 && box.height > 0;
    });
    const heights = buttons.map((element) => Math.round(element.getBoundingClientRect().height * 10) / 10);
    return {
      viewportWidth: window.innerWidth,
      documentWidth: document.documentElement.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
      buttonCount: buttons.length,
      minButtonHeight: heights.length ? Math.min(...heights) : null,
      maxButtonHeight: heights.length ? Math.max(...heights) : null,
      buttons: buttons.slice(0, 40).map((element) => ({
        text: String(element.innerText || element.getAttribute("aria-label") || "").replace(/\\s+/g, " ").trim().slice(0, 60),
        height: Math.round(element.getBoundingClientRect().height * 10) / 10,
        width: Math.round(element.getBoundingClientRect().width * 10) / 10,
      })),
    };
  })()`);
}
async function capturePage(cdp, width, name, path, readyExpression) {
  await navigate(cdp, path);
  await waitFor(cdp, readyExpression, `${name} ready`);
  await dismissDisclaimer(cdp);
  await wait(220);
  const metrics = await collectMetrics(cdp);
  await screenshot(cdp, join(artifactDir, `${name}-${width}.png`));
  return metrics;
}
async function importCheck(cdp, width) {
  await setViewport(cdp, width);
  await navigate(cdp, "/admin/import");
  await waitFor(cdp, 'document.querySelector(".import-drop-zone")', "import drop zone");
  await dismissDisclaimer(cdp);
  await cdp.evaluate(`(() => {
    window.__qaFileClicks = 0;
    const input = document.querySelector('.import-drop-zone input[type="file"]');
    if (!input) return false;
    input.click = () => { window.__qaFileClicks += 1; };
    return true;
  })()`);
  await cdp.evaluate('document.querySelector(".import-drop-zone").click()');
  await wait(250);
  const result = await cdp.evaluate(`(() => ({
    filePickerClicks: window.__qaFileClicks || 0,
    notice: document.querySelector(".mobile-import-notice")?.innerText.replace(/\\s+/g, " ").trim() || "",
    noticeVisible: Boolean(document.querySelector(".mobile-import-notice")),
  }))()`);
  await screenshot(cdp, join(artifactDir, `import-${width}.png`));
  return result;
}
async function difficultyCheck(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/");
  await waitFor(cdp, 'document.querySelector(".bank-mobile-filters")', "mobile filters");
  await dismissDisclaimer(cdp);
  const openDifficulty = () => cdp.evaluate(`document.querySelectorAll(".bank-mobile-filters .bank-filter-trigger")[1].click()`);
  await openDifficulty();
  await waitFor(cdp, 'document.querySelector(".bank-filter-modal")', "difficulty modal");
  const initial = await cdp.evaluate(`(() => ({
    dialogText: document.querySelector(".bank-filter-modal").innerText.replace(/\\s+/g, " ").trim(),
    groups: Array.from(document.querySelectorAll(".bank-filter-modal [role=group]")).map((group) => ({
      label: group.getAttribute("aria-label"),
      levels: Array.from(group.querySelectorAll("button")).map((button) => button.textContent.trim()),
    })),
    shortcutVisible: ["全部难度", "L0–L1", "L2–L3", "L4–L5"].some((text) => document.querySelector(".bank-filter-modal")?.innerText.includes(text)),
  }))()`);
  await cdp.evaluate(`Array.from(document.querySelectorAll('[aria-label="最低难度"] button')).find((button) => button.textContent.trim() === "L3").click()`);
  await waitFor(cdp, '!document.querySelector(".bank-filter-modal")', "difficulty close after min");
  await openDifficulty();
  await waitFor(cdp, 'document.querySelector(".bank-filter-modal")', "difficulty reopen");
  await cdp.evaluate(`Array.from(document.querySelectorAll('[aria-label="最高难度"] button')).find((button) => button.textContent.trim() === "L4").click()`);
  await waitFor(cdp, '!document.querySelector(".bank-filter-modal")', "difficulty close after max");
  const summary = await cdp.evaluate(`document.querySelectorAll(".bank-mobile-filters .bank-filter-trigger")[1].innerText.replace(/\\s+/g, " ").trim()`);
  await screenshot(cdp, join(artifactDir, "difficulty-L3-L4-375.png"));
  return { ...initial, summary, closedAfterSelection: true };
}
async function addQuestionCheck(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/admin/question-new");
  await waitFor(cdp, 'document.querySelector(".manual-question-page")', "manual question page");
  await dismissDisclaimer(cdp);
  const result = await cdp.evaluate(`(() => {
    const setValue = (element, value) => {
      const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    };
    const stem = document.querySelector(".manual-question-page textarea");
    const inputs = document.querySelectorAll(".manual-question-page input.input");
    const textareas = document.querySelectorAll(".manual-question-page textarea");
    setValue(stem, "验收题：计算 $\\int_0^1 x\\,dx$。");
    setValue(inputs[0], "1/2");
    setValue(textareas[1], "由定积分定义计算。");
    return true;
  })()`);
  await wait(250);
  const before = await cdp.evaluate(`(() => ({
    title: document.querySelector(".manual-question-page h1")?.textContent.trim() || "",
    aiTools: Array.from(document.querySelectorAll(".manual-ai-actions button")).map((button) => ({
      text: button.textContent.replace(/\\s+/g, " ").trim(),
      disabled: button.disabled,
    })),
  }))()`);
  await cdp.evaluate(`Array.from(document.querySelectorAll(".manual-ai-actions button")).find((button) => button.textContent.trim() === "预览")?.click()`);
  await waitFor(cdp, 'document.querySelector(".manual-preview-card")', "manual preview");
  return { fillResult: result, ...before, previewRendered: true };
}
async function setReviewFixture(cdp) {
  return cdp.evaluate(`new Promise((resolveOpen, reject) => {
    const request = indexedDB.open("gaoshu", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction("questions", "readwrite");
      const store = transaction.objectStore("questions");
      const getRequest = store.get(${JSON.stringify(firstQuestion.id)});
      getRequest.onerror = () => reject(getRequest.error);
      getRequest.onsuccess = () => {
        const current = getRequest.result;
        if (!current) return reject(new Error("Fixture question not found"));
        store.put({ ...current, proof_state: "offline" });
      };
      transaction.oncomplete = () => resolveOpen(true);
      transaction.onerror = () => reject(transaction.error);
    };
  })`);
}
async function modifyAndAiCheck(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/home");
  await waitFor(cdp, 'document.querySelector(".wb-page")', "seed home");
  await setReviewFixture(cdp);
  await navigate(cdp, "/admin/review");
  await wait(1200);
  await dismissDisclaimer(cdp);
  const reviewReady = await cdp.evaluate('Boolean(document.querySelector(".review-action-row"))');
  if (!reviewReady) {
    await screenshot(cdp, join(artifactDir, "edit-ai-debug-375.png"));
    return {
      editClicked: false,
      editFields: 0,
      aiClicked: false,
      aiMenu: [],
      debug: await cdp.evaluate(`(() => ({
        url: location.href,
        title: document.title,
        bodyText: document.body.innerText.replace(/\\s+/g, " ").trim().slice(0, 1200),
        bodyHtml: document.body.innerHTML.slice(0, 1600),
        actionRows: document.querySelectorAll(".review-action-row").length,
        buttons: Array.from(document.querySelectorAll("button")).slice(0, 40).map((button) => button.textContent.replace(/\\s+/g, " ").trim()),
        errors: window.__qaErrors.slice(-5),
      }))()`),
    };
  }
  const editClicked = await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent.trim() === "可视化编辑");
    button?.click();
    return Boolean(button);
  })()`);
  await waitFor(cdp, 'document.querySelector("[aria-label=\\"可视化编辑当前题\\"]")', "visual edit panel");
  const editFields = await cdp.evaluate('document.querySelectorAll("[aria-label=\\"可视化编辑当前题\\"] input, [aria-label=\\"可视化编辑当前题\\"] textarea").length');
  const aiClicked = await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll("button")).find((item) => item.textContent.includes("AI 工具"));
    button?.click();
    return Boolean(button);
  })()`);
  await wait(180);
  const aiMenu = await cdp.evaluate(`Array.from(document.querySelectorAll(".dropdown-menu button")).map((button) => button.textContent.replace(/\\s+/g, " ").trim())`);
  await screenshot(cdp, join(artifactDir, "edit-ai-375.png"));
  return { editClicked, editFields, aiClicked, aiMenu };
}
async function serviceWorkerCheck(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/home");
  await waitFor(cdp, 'document.querySelector(".wb-page")', "service worker home");
  await navigate(cdp, "/home");
  await wait(500);
  return cdp.evaluate(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    return {
      controller: Boolean(navigator.serviceWorker.controller),
      activeState: registration?.active?.state || null,
      waitingState: registration?.waiting?.state || null,
      installingState: registration?.installing?.state || null,
      controlledUrl: navigator.serviceWorker.controller?.scriptURL || null,
    };
  })()`);
}

const preview = spawn(process.execPath, [join(rootDir, "node_modules", "vite", "bin", "vite.js"), "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"], { cwd: rootDir, windowsHide: true, stdio: "ignore" });
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-thirteenth-"));
const chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--remote-debugging-port=0", `--user-data-dir=${profileDir}`, previewUrl], { windowsHide: true, stdio: "ignore" });
let cdp;
try {
  await waitForHttp(previewUrl);
  const activePortFile = join(profileDir, "DevToolsActivePort");
  await waitForFile(activePortFile);
  const debugPort = readFileSync(activePortFile, "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(debugPort);
  const { send } = cdp;
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      window.__qaErrors = [];
      window.addEventListener("error", (event) => window.__qaErrors.push(String(event.error?.stack || event.message)));
      window.addEventListener("unhandledrejection", (event) => window.__qaErrors.push(String(event.reason?.stack || event.reason)));
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date(Date.now() - 60000).toISOString());
        localStorage.setItem("gs_user", JSON.stringify({ user_id: "qa-teacher", nickname: "验收老师", role: "teacher", token: "local-token-qa-teacher" }));
        localStorage.setItem("gs_llm", JSON.stringify({ key: "qa-dummy-key", base: "https://example.invalid/v1", model: "qa-model" }));
        localStorage.setItem("gs_practice", JSON.stringify({ ids: ${JSON.stringify(practiceIds)}, index: 0, source: "第十三批验收练习单", why: {}, notices: [] }));
      } catch {}
    })();`,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important;caret-color:transparent!important}";
      document.head.append(style);
    })`,
  });
  const report = { phase, screens: {}, checks: {} };
  for (const width of [375, 1280]) {
    await setViewport(cdp, width);
    report.screens[width] = {};
    for (const [name, path, ready] of [
      ["home", "/home", 'document.querySelector(".wb-page")'],
      ["bank", "/", 'document.querySelector(".bank-page")'],
      ["practice", `/practice/${firstQuestion.id}`, 'document.querySelector(".practice-submit-action")'],
      ["profile", "/me", 'document.querySelector(".profile-page")'],
      ["settings", "/settings", 'document.querySelector(".settings-hub")'],
    ]) {
      report.screens[width][name] = await capturePage(cdp, width, name, path, ready);
    }
  }
  report.checks.importMobile = await importCheck(cdp, 375);
  report.checks.importDesktop = await importCheck(cdp, 1280);
  report.checks.difficulty = await difficultyCheck(cdp);
  report.checks.addQuestion = await addQuestionCheck(cdp);
  report.checks.modifyAndAi = await modifyAndAiCheck(cdp);
  report.checks.serviceWorker = await serviceWorkerCheck(cdp);
  writeFileSync(join(artifactDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(JSON.stringify({
    phase,
    importMobile: report.checks.importMobile,
    importDesktop: report.checks.importDesktop,
    difficulty: report.checks.difficulty,
    addQuestion: report.checks.addQuestion,
    modifyAndAi: report.checks.modifyAndAi,
    serviceWorker: report.checks.serviceWorker,
    screens: Object.fromEntries(Object.entries(report.screens).map(([width, pages]) => [width, Object.fromEntries(Object.entries(pages).map(([name, metrics]) => [name, { horizontalOverflow: metrics.horizontalOverflow, documentWidth: metrics.documentWidth, minButtonHeight: metrics.minButtonHeight, maxButtonHeight: metrics.maxButtonHeight }]))])),
  }, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (resolvedProfile.startsWith(resolve(tmpdir())) && resolvedProfile.includes("gaoshu-mobile-thirteenth-")) {
    rmSync(resolvedProfile, { recursive: true, force: true });
  }
}