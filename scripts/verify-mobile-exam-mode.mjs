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
const appRoot = resolve(process.env.QA_APP_ROOT || rootDir);
const phase = process.env.QA_PHASE || "after";
const previewPort = Number(process.env.PREVIEW_PORT || (phase === "baseline" ? 4217 : 4218));
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const artifactDir = resolve(
  process.env.QA_DIR || join(rootDir, ".qa", "mobile-exam-mode", phase),
);
const seed = JSON.parse(readFileSync(join(rootDir, "public", "seed-questions.json"), "utf8"));
const firstQuestion = seed[0];

mkdirSync(artifactDir, { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function readApiKey(name) {
  const envPath = process.env.EXAM_QA_KEY_FILE ||
    "C:/Users/mysk2008/AppData/Local/hermes/.env";
  if (!existsSync(envPath)) return "";
  const text = readFileSync(envPath, "utf8");
  const line = text.split(/\r?\n/).find((row) =>
    new RegExp(`^\\s*${name}\\s*=`).test(row));
  return line
    ? line.replace(new RegExp(`^\\s*${name}\\s*=\\s*`), "")
      .trim()
      .replace(/^['"]|['"]$/g, "")
    : "";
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

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Preview is still starting.
    }
    await sleep(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (existsSync(path)) return;
    await sleep(80);
  }
  throw new Error(`Timed out waiting for ${path}`);
}

async function connectCdp(port) {
  let target;
  for (let index = 0; index < 240; index += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
        .then((response) => response.json());
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {
      // Chrome is still starting.
    }
    await sleep(80);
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

  const send = (method, params = {}) => new Promise((resolveSend, rejectSend) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveSend, reject: rejectSend });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const waitForEvent = (method, timeoutMs = 30000) => new Promise((resolveEvent, rejectEvent) => {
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
  const evaluate = async (expression) => {
    const response = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (response.exceptionDetails) {
      throw new Error(
        response.exceptionDetails.exception?.description ||
        response.exceptionDetails.text,
      );
    }
    return response.result.value;
  };
  return { socket, send, evaluate, waitForEvent };
}

async function setViewport(cdp, width, height = 980) {
  const mobile = width < 600;
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: mobile
      ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"
      : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
        "(KHTML, like Gecko) Chrome/126.0 Safari/537.36",
    platform: mobile ? "Linux armv8l" : "Win32",
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: mobile,
    maxTouchPoints: mobile ? 5 : 1,
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
}

async function navigate(cdp, path) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(path, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await sleep(450);
}

async function waitFor(cdp, expression, label, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function dismissDisclaimer(cdp) {
  await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".modal .btn-primary"))
      .find((item) => item.textContent.includes("我已阅读并同意"));
    button?.click();
  })()`);
  await sleep(120);
}

async function screenshot(cdp, name) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  writeFileSync(join(artifactDir, name), Buffer.from(shot.data, "base64"));
}

async function collectModeMetrics(cdp) {
  return cdp.evaluate(`(() => {
    const grid = document.querySelector(".practice-mode-grid");
    const buttons = Array.from(grid?.querySelectorAll(":scope > button") || []);
    return {
      viewportWidth: window.innerWidth,
      gridScrollWidth: grid?.scrollWidth ?? null,
      gridClientWidth: grid?.clientWidth ?? null,
      overflow: Boolean(grid && grid.scrollWidth > grid.clientWidth),
      labels: buttons.map((button) => button.textContent.trim()),
      top: buttons.map((button) => Math.round(button.getBoundingClientRect().top * 10) / 10),
      heights: buttons.map((button) => Math.round(button.getBoundingClientRect().height * 10) / 10),
      fontSizes: buttons.map((button) => getComputedStyle(button).fontSize),
      flexBasis: buttons.map((button) => getComputedStyle(button).flexBasis),
      sameTop: buttons.length > 1 &&
        buttons.every((button) =>
          Math.round(button.getBoundingClientRect().top * 10) ===
          Math.round(buttons[0].getBoundingClientRect().top * 10)),
    };
  })()`);
}

async function openExamMode(cdp) {
  const clicked = await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".practice-mode-grid > button"))
      .find((item) => item.textContent.includes("历年真题"));
    button?.click();
    return Boolean(button);
  })()`);
  if (!clicked) throw new Error("Exam mode button not found");
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-paper-button").length > 0',
    "exam papers",
  );
}

async function verifyLayout(cdp) {
  const results = {};
  for (const width of [375, 320]) {
    await setViewport(cdp, width);
    await navigate(cdp, "/practice/start");
    await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "practice modes");
    await dismissDisclaimer(cdp);
    results[width] = await collectModeMetrics(cdp);
    if (width === 375) await screenshot(cdp, "01-four-modes-375.png");
  }
  return results;
}

async function verifyPapers(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "practice modes");
  await dismissDisclaimer(cdp);
  await openExamMode(cdp);
  await screenshot(cdp, "02-exam-paper-list-375.png");

  const list = await cdp.evaluate(`(() => {
    const buttons = Array.from(document.querySelectorAll(".exam-paper-button"));
    return {
      total: buttons.length,
      questionTotal: buttons.reduce((sum, button) => {
        const match = button.textContent.match(/(\\d+)\\s*题/);
        return sum + (match ? Number(match[1]) : 0);
      }, 0),
      summary: document.querySelector(".exam-paper-summary")?.innerText
        .replace(/\\s+/g, " ").trim() || "",
      firstRows: buttons.slice(0, 5).map((button) =>
        button.innerText.replace(/\\s+/g, " ").trim()),
    };
  })()`);

  await cdp.evaluate('document.querySelector(".exam-paper-button")?.click()');
  await waitFor(cdp, 'document.querySelector(".exam-question-row")', "paper detail");
  await screenshot(cdp, "03-exam-paper-detail-375.png");
  const detail = await cdp.evaluate(`(() => ({
    title: document.querySelector(".exam-paper-detail h2")?.textContent.trim() || "",
    badge: document.querySelector(".exam-paper-detail-head .tag")?.textContent.trim() || "",
    rowCount: document.querySelectorAll(".exam-question-row").length,
    firstRows: Array.from(document.querySelectorAll(".exam-question-row")).slice(0, 3)
      .map((row) => ({
        text: row.innerText.replace(/\\s+/g, " ").trim(),
        checked: row.querySelector("input")?.checked,
      })),
  }))()`);

  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-paper-actions button"))
    .find((button) => button.textContent.includes("导出这套"))?.click()`);
  await waitFor(cdp, 'document.querySelector(".modal")', "export dialog");
  const exportDialogTitle = await cdp.evaluate(
    'document.querySelector(".modal-title")?.textContent.trim() || ""',
  );
  await cdp.evaluate('document.querySelector(".modal-close")?.click()');
  await waitFor(cdp, '!document.querySelector(".modal")', "export dialog closed");

  const selectedIds = await cdp.evaluate(`(() => {
    const inputs = Array.from(document.querySelectorAll(".exam-question-row input"));
    inputs.forEach((input) => { if (input.checked) input.click(); });
    inputs.slice(0, 3).forEach((input) => input.click());
    return inputs.slice(0, 3).map((input) => {
      const text = input.closest(".exam-question-row").innerText;
      return text.match(/GS\\d-[^\\s]+/)?.[0] || "";
    });
  })()`);
  await waitFor(
    cdp,
    'document.querySelector(".exam-paper-actions .btn-primary")?.textContent.includes("3")',
    "three selected",
  );
  await cdp.evaluate(`(() => {
    const button = document.querySelector(".exam-paper-actions .btn-primary");
    button?.click();
  })()`);
  await waitFor(
    cdp,
    'location.pathname.startsWith("/practice/") && location.pathname !== "/practice/start"',
    "selected practice route",
  );
  await waitFor(cdp, 'document.querySelector(".practice-head")', "selected question page");
  const session = await cdp.evaluate(`(() => {
    const saved = JSON.parse(localStorage.getItem("gs_practice") || "null");
    return {
      path: location.pathname,
      ids: saved?.ids || [],
      source: saved?.source || "",
      questionCount: document.querySelectorAll(".practice-meta").length,
      progress: document.querySelector(".practice-head .dim")?.innerText
        .replace(/\\s+/g, " ").trim() || "",
    };
  })()`);

  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  await cdp.evaluate('document.querySelector(".exam-paper-button")?.click()');
  await waitFor(cdp, 'document.querySelector(".exam-question-row")', "paper detail for whole set");
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-paper-actions button"))
    .find((button) => button.textContent.includes("整套练习"))?.click()`);
  await waitFor(cdp, 'document.querySelector(".practice-head")', "whole set practice");
  const wholeSet = await cdp.evaluate(`(() => {
    const saved = JSON.parse(localStorage.getItem("gs_practice") || "null");
    return {
      ids: saved?.ids || [],
      source: saved?.source || "",
      progress: document.querySelector(".practice-head .dim")?.innerText
        .replace(/\\s+/g, " ").trim() || "",
    };
  })()`);
  return {
    list,
    detail,
    exportDialogTitle,
    selectedIds,
    session,
    wholeSet,
    selectedIdsMatch: session.ids.length === selectedIds.length &&
      session.ids.every((id, index) => id === selectedIds[index]),
  };
}

async function populateOldIndexedDb(cdp) {
  await cdp.send("Storage.clearDataForOrigin", {
    origin: previewUrl.replace(/\/$/, ""),
    storageTypes: "indexeddb",
  });
  await navigate(cdp, "/manifest.webmanifest");
  await cdp.evaluate(`new Promise((resolveDone, reject) => {
    const request = indexedDB.open("gaoshu", 1);
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore("questions", { keyPath: "id" });
      const attempts = db.createObjectStore("attempts", { keyPath: "id", autoIncrement: true });
      attempts.createIndex("questionId", "questionId", { unique: false });
      db.createObjectStore("mastery", { keyPath: "kp" });
      db.createObjectStore("meta", { keyPath: "key" });
    };
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["questions", "meta"], "readwrite");
      tx.objectStore("questions").put({
        id: ${JSON.stringify(firstQuestion.id)},
        stem: ${JSON.stringify(firstQuestion.stem)},
        options: ${JSON.stringify(firstQuestion.options)},
        answer: ${JSON.stringify(firstQuestion.answer)},
        solution: ${JSON.stringify(firstQuestion.solution)},
        type: ${JSON.stringify(firstQuestion.type)},
        level: ${JSON.stringify(firstQuestion.level)},
        chapter: ${JSON.stringify(firstQuestion.chapter)},
        kp_main: ${JSON.stringify(firstQuestion.kp)},
        kp_rel: ${JSON.stringify(firstQuestion.tags)},
        source: ${JSON.stringify(firstQuestion.source)},
        images: ${JSON.stringify(firstQuestion.images)},
      });
      tx.objectStore("meta").put({ key: "seedVersion", value: {
        version: "2026-12-03.1",
        count: 1,
        sha256: "",
      } });
      tx.objectStore("meta").put({ key: "questionCount", value: 1 });
      tx.oncomplete = () => resolveDone(true);
      tx.onerror = () => reject(tx.error);
    };
  })`);
  return cdp.evaluate(`new Promise((resolveDone, reject) => {
    const request = indexedDB.open("gaoshu", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction("questions", "readonly");
      const get = tx.objectStore("questions").get(${JSON.stringify(firstQuestion.id)});
      get.onsuccess = () => resolveDone({
        count: 1,
        examYearInOldRecord: Object.hasOwn(get.result || {}, "exam_year"),
        examTypeInOldRecord: Object.hasOwn(get.result || {}, "exam_type"),
        examOrgInOldRecord: Object.hasOwn(get.result || {}, "exam_org"),
      });
      get.onerror = () => reject(get.error);
    };
  })`);
}

async function readIndexedDbState(cdp) {
  return cdp.evaluate(`new Promise((resolveDone, reject) => {
    const request = indexedDB.open("gaoshu", 1);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const tx = db.transaction(["questions", "meta"], "readonly");
      const questions = tx.objectStore("questions");
      const meta = tx.objectStore("meta");
      const count = questions.count();
      const get = questions.get(${JSON.stringify(firstQuestion.id)});
      const version = meta.get("seedVersion");
      tx.oncomplete = () => resolveDone({
        count: count.result,
        seedVersion: version.result?.value || null,
        examYear: get.result?.exam_year ?? null,
        examType: get.result?.exam_type ?? "",
        examOrg: get.result?.exam_org ?? "",
      });
      tx.onerror = () => reject(tx.error);
    };
  })`);
}

async function verifyMigration(cdp) {
  const before = await populateOldIndexedDb(cdp);
  await navigate(cdp, "/practice/start");
  await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "mode page after migration");
  const started = Date.now();
  let after = null;
  while (Date.now() - started < 30000) {
    after = await readIndexedDbState(cdp);
    if (after.count === 1603 && after.seedVersion?.version === "2026-12-08.1") break;
    await sleep(250);
  }
  return { before, after };
}

async function verifyAi(cdp) {
  await setViewport(cdp, 375, 1200);
  await navigate(cdp, "/practice/start");
  await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "modes for AI");
  await dismissDisclaimer(cdp);
  await openExamMode(cdp);
  const request = "从2024年和2025年考研真题中挑20道，按从易到难排，预算30分钟";
  await cdp.evaluate(`(() => {
    const textarea = document.querySelector(".ai-exam-composer textarea");
    const input = document.querySelector(".ai-exam-composer input[type=number]");
    const setter = (element, value, proto) => {
      Object.getOwnPropertyDescriptor(proto, "value").set.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
    };
    setter(textarea, ${JSON.stringify(request)}, HTMLTextAreaElement.prototype);
    setter(input, "30", HTMLInputElement.prototype);
    return true;
  })()`);
  await sleep(150);
  const beforeRun = await cdp.evaluate(`(() => {
    const llm = JSON.parse(localStorage.getItem("gs_llm") || "{}");
    return {
      keyLoaded: Boolean(llm.key),
      base: llm.base || "",
      model: llm.model || "",
      runText: document.querySelector(".ai-exam-run")?.textContent.trim() || "",
      runDisabled: Boolean(document.querySelector(".ai-exam-run")?.disabled),
      notices: Array.from(document.querySelectorAll(".ai-exam-composer .notice"))
        .map((item) => item.innerText.replace(/\\s+/g, " ").trim()),
    };
  })()`);
  await cdp.evaluate(
    'document.querySelector(".ai-exam-composer")?.scrollIntoView({block:"start"})',
  );
  await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".ai-exam-composer button"))
      .find((item) => item.textContent.includes("让 AI 组卷"));
    button?.click();
  })()`);
  await waitFor(
    cdp,
    'document.querySelector(".ai-exam-composer")?.dataset.aiPaperResult || ' +
      'document.querySelector(".ai-exam-composer .notice[style*=bad]")',
    "AI paper result",
    120000,
  );
  const result = await cdp.evaluate(`(() => {
    const section = document.querySelector(".ai-exam-composer");
    const raw = section?.dataset.aiPaperResult || "";
    return {
      raw,
      parsed: raw ? JSON.parse(raw) : null,
      reasonText: document.querySelector(".ai-exam-reason")?.innerText
        .replace(/\\s+/g, " ").trim() || "",
      notices: Array.from(section?.querySelectorAll(".notice") || [])
        .map((item) => item.innerText.replace(/\\s+/g, " ").trim()),
      runText: document.querySelector(".ai-exam-run")?.textContent.trim() || "",
    };
  })()`);
  await screenshot(cdp, "04-ai-paper-result-375.png");
  return { request, beforeRun, ...result };
}

const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
const preview = spawn(
  process.execPath,
  [viteBin, "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
  { cwd: appRoot, windowsHide: true, stdio: "ignore" },
);
const profileDir = mkdtempSync(join(tmpdir(), `gaoshu-exam-${phase}-`));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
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
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");

  const llmKey = readApiKey(process.env.EXAM_QA_KEY_NAME || "DEEPSEEK_API_KEY");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      window.__qaErrors = [];
      window.addEventListener("error", (event) =>
        window.__qaErrors.push(String(event.error?.stack || event.message)));
      window.addEventListener("unhandledrejection", (event) =>
        window.__qaErrors.push(String(event.reason?.stack || event.reason)));
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date(Date.now() - 60000).toISOString());
        if (${JSON.stringify(llmKey)}) {
          localStorage.setItem("gs_llm", JSON.stringify({
            key: ${JSON.stringify(llmKey)},
            base: ${JSON.stringify(process.env.EXAM_QA_LLM_BASE || "https://api.deepseek.com")},
            model: ${JSON.stringify(process.env.EXAM_QA_LLM_MODEL || "deepseek-chat")}
          }));
        }
      } catch {}
    })();`,
  });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
      document.head.append(style);
    })`,
  });

  let report;
  if (phase === "baseline") {
    await setViewport(cdp, 375);
    await navigate(cdp, "/practice/start");
    await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "baseline modes");
    await dismissDisclaimer(cdp);
    report = { phase, metrics: await collectModeMetrics(cdp) };
  } else {
    report = {
      phase,
      llmKeyLoaded: Boolean(llmKey),
      llmModel: process.env.EXAM_QA_LLM_MODEL || "deepseek-chat",
      layout: await verifyLayout(cdp),
      papers: await verifyPapers(cdp),
      migration: await verifyMigration(cdp),
    };
    if (llmKey && process.env.SKIP_EXAM_AI !== "1") {
      report.ai = await verifyAi(cdp);
    }
    report.errors = await cdp.evaluate("window.__qaErrors || []");
  }
  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  try { cdp?.socket.close(); } catch {}
  stopProcess(chrome);
  stopProcess(preview);
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
