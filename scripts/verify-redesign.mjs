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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-redesign-qa";
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4173);
const previewUrl = `http://127.0.0.1:${previewPort}/`;

mkdirSync(artifactDir, { recursive: true });

function delay(ms) {
  return new Promise((done) => setTimeout(done, ms));
}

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
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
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
  for (let index = 0; index < 240; index += 1) {
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
      (response) => response.json(),
    );
    target = targets.find((item) => item.type === "page");
    if (target) break;
    await delay(100);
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

  function waitForEvent(method, timeoutMs = 15000) {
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
        response.exceptionDetails.exception?.description ||
          response.exceptionDetails.text,
      );
    }
    return response.result.value;
  }

  return { socket, send, evaluate, waitForEvent };
}

async function waitFor(cdp, expression, label, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await delay(80);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function navigate(cdp, href) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(href, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
}

async function screenshot(cdp, filename) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  writeFileSync(join(artifactDir, filename), Buffer.from(shot.data, "base64"));
}

async function measurePage(cdp) {
  return cdp.evaluate(`(() => {
    const viewport = window.innerWidth;
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none" && style.visibility !== "hidden" &&
        Number(style.opacity || 1) > 0 && rect.width > 0 && rect.height > 0;
    };
    const inScroller = (element) => {
      let node = element.parentElement;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        if (["auto", "scroll"].includes(style.overflowX)) return true;
        node = node.parentElement;
      }
      return false;
    };
    const overflowNodes = Array.from(document.querySelectorAll("body *"))
      .filter(visible)
      .filter((element) => !inScroller(element))
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          tag: element.tagName.toLowerCase(),
          className: typeof element.className === "string" ? element.className : "",
          text: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 60),
          left: Math.round(rect.left),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
        };
      })
      .filter((item) => item.left < -1 || item.right > viewport + 1)
      .slice(0, 20);

    const buttons = Array.from(document.querySelectorAll("button, a.btn"))
      .filter(visible)
      .map((element) => {
        const rect = element.getBoundingClientRect();
        return {
          text: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 40),
          left: rect.left,
          right: rect.right,
          top: rect.top,
          bottom: rect.bottom,
        };
      });
    const overlaps = [];
    for (let left = 0; left < buttons.length; left += 1) {
      for (let right = left + 1; right < buttons.length; right += 1) {
        const a = buttons[left];
        const b = buttons[right];
        if (a.text === b.text) continue;
        const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (overlapX > 2 && overlapY > 2) overlaps.push([a.text, b.text]);
      }
    }

    const clippedText = Array.from(document.querySelectorAll("h1,h2,h3,p,button,a,strong,span"))
      .filter(visible)
      .filter((element) => {
        const text = (element.textContent || "").trim();
        if (!text || text.length < 4) return false;
        const style = getComputedStyle(element);
        return ["hidden", "clip"].includes(style.overflow) &&
          element.scrollWidth > element.clientWidth + 2;
      })
      .map((element) => (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 70))
      .slice(0, 20);

    const navLabels = Array.from(document.querySelectorAll(".mobile-dock-link"))
      .map((item) => item.textContent.trim());
    const actionTitles = Array.from(document.querySelectorAll(".wb-action-card strong"))
      .map((item) => item.textContent.trim());
    const roleUser = (() => {
      try { return JSON.parse(localStorage.getItem("gs_user") || "null"); } catch { return null; }
    })();
    const title = document.querySelector("main h1, main h2")?.textContent.replace(/\\s+/g, " ").trim() || "";

    return {
      path: location.hash.replace(/^#/, ""),
      title,
      role: roleUser?.role || "guest",
      roleHome: document.querySelector("[data-role]")?.dataset.role || null,
      viewport,
      documentWidth: document.documentElement.scrollWidth,
      bodyWidth: document.body.scrollWidth,
      horizontalOverflow: document.documentElement.scrollWidth > viewport + 1,
      overflowNodes,
      buttonOverlaps: overlaps.slice(0, 12),
      clippedText,
      navLabels,
      actionTitles,
    };
  })()`);
}

async function seedAccounts(cdp) {
  await cdp.evaluate(`(async () => {
    const hash = async (value) => {
      const bytes = new TextEncoder().encode(value);
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    };
    const passwordHash = await hash("1234");
    const db = await new Promise((resolveOpen, rejectOpen) => {
      const request = indexedDB.open("gaoshu", 1);
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    const transaction = db.transaction("meta", "readwrite");
    transaction.objectStore("meta").put({
      key: "localUsers",
      value: [
        {
          user_id: "local-student-qa",
          nickname: "学生小林",
          role: "student",
          class_code: "QA01",
          password_hash: passwordHash,
        },
        {
          user_id: "local-teacher-qa",
          nickname: "教师周",
          role: "teacher",
          class_code: null,
          password_hash: passwordHash,
        },
        {
          user_id: "local-admin-qa",
          nickname: "管理员陈",
          role: "admin",
          class_code: null,
          password_hash: passwordHash,
        },
      ],
    });
    await new Promise((resolveDone, rejectDone) => {
      transaction.oncomplete = resolveDone;
      transaction.onerror = () => rejectDone(transaction.error);
    });
    db.close();
  })()`);
}

async function loginAs(cdp, { nickname, role }) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  await cdp.send("Page.navigate", {
    url: `${previewUrl}?qa=${Date.now()}#/login`,
  });
  await loaded;
  await cdp.evaluate(`(() => {
    localStorage.removeItem("gs_user");
    sessionStorage.clear();
  })()`);
  const reloaded = cdp.waitForEvent("Page.loadEventFired");
  await cdp.send("Page.reload", { ignoreCache: false });
  await reloaded;
  await waitFor(cdp, `document.querySelector("#n") && document.querySelector("#p")`, "login form");
  await cdp.evaluate(`(() => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
    const nickname = document.querySelector("#n");
    const password = document.querySelector("#p");
    setter.call(nickname, ${JSON.stringify(nickname)});
    nickname.dispatchEvent(new Event("input", { bubbles: true }));
    setter.call(password, "1234");
    password.dispatchEvent(new Event("input", { bubbles: true }));
    document.querySelector("form button[type=submit]").click();
  })()`);
  await waitFor(cdp, `localStorage.getItem("gs_user")`, `${role} login`);
  await waitFor(cdp, `location.hash.includes("/home")`, `${role} home route`);
  await waitFor(cdp, `document.querySelector("[data-role]")?.dataset.role === "${role}"`, `${role} role UI`);
  await waitFor(cdp, `document.querySelectorAll(".mobile-dock-link").length === 4`, "mobile dock");
  await waitFor(cdp, `!document.querySelector(".toast")`, `${role} toast clear`, 6000);
}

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
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-redesign-qa-"));
const chrome = spawn(
  chromePath,
  [
    "--headless=new",
    "--disable-gpu",
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-extensions",
    "--disable-dev-shm-usage",
    "--remote-debugging-port=0",
    `--user-data-dir=${profileDir}`,
    previewUrl,
  ],
  { windowsHide: true, stdio: "ignore" },
);

let cdp;
const report = { roles: {}, pages: [], offline: null };
try {
  console.error("qa:wait-preview");
  await waitForHttp(previewUrl);
  const activePortFile = join(profileDir, "DevToolsActivePort");
  await waitForFile(activePortFile);
  const debugPort = readFileSync(activePortFile, "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(debugPort);
  const { send, evaluate } = cdp;
  console.error("qa:cdp-connected");

  await send("Page.enable");
  await send("Network.enable");
  await send("Runtime.enable");
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
    platform: "Linux armv8l",
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 900,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  console.error("qa:page-configured");
  await waitForHttp(previewUrl);
  await waitFor(cdp, `document.querySelector(".wb-page")`, "first page");
  console.error("qa:page-loaded");
  await seedAccounts(cdp);
  console.error("qa:accounts-seeded");

  for (const account of [
    { nickname: "学生小林", role: "student", slug: "student" },
    { nickname: "教师周", role: "teacher", slug: "teacher" },
    { nickname: "管理员陈", role: "admin", slug: "admin" },
  ]) {
    await loginAs(cdp, account);
    console.error(`qa:logged-in-${account.role}`);
    await waitFor(cdp, `document.querySelectorAll(".wb-action-card").length >= 4`, `${account.role} actions`);
    await screenshot(cdp, `role-${account.slug}-375.png`);
    report.roles[account.role] = await measurePage(cdp);
  }

  await loginAs(cdp, { nickname: "学生小林", role: "student" });
  const studentRoutes = [
    ["home", "/home"],
    ["bank", "/bank"],
    ["practice", "/practice/start"],
    ["profile", "/me"],
    ["wrongbook", "/books/wrong"],
    ["favorites", "/books/favorite"],
    ["settings", "/settings"],
    ["guide", "/guide"],
    ["about", "/about"],
  ];
  for (const [slug, route] of studentRoutes) {
    await evaluate(`location.hash = ${JSON.stringify(`#${route}`)}`);
    await waitFor(cdp, `location.hash === ${JSON.stringify(`#${route}`)}`, `${route} route`);
    await delay(700);
    await screenshot(cdp, `page-${slug}-375.png`);
    report.pages.push({ route, screenshot: `page-${slug}-375.png`, ...(await measurePage(cdp)) });
  }

  await loginAs(cdp, { nickname: "教师周", role: "teacher" });
  await evaluate(`location.hash = "#/teacher"`);
  await delay(900);
  await screenshot(cdp, "page-teacher-dashboard-375.png");
  report.pages.push({
    route: "/teacher",
    screenshot: "page-teacher-dashboard-375.png",
    ...(await measurePage(cdp)),
  });

  await loginAs(cdp, { nickname: "管理员陈", role: "admin" });
  await evaluate(`location.hash = "#/admin/import"`);
  await delay(1000);
  await screenshot(cdp, "page-admin-import-375.png");
  report.pages.push({
    route: "/admin/import",
    screenshot: "page-admin-import-375.png",
    ...(await measurePage(cdp)),
  });

  await loginAs(cdp, { nickname: "学生小林", role: "student" });
  await waitFor(cdp, `navigator.serviceWorker?.ready`, "service worker ready");
  await waitFor(cdp, `navigator.serviceWorker?.controller`, "service worker controller");
  const onlineDb = await evaluate(`(async () => {
    const db = await new Promise((resolveOpen, rejectOpen) => {
      const request = indexedDB.open("gaoshu");
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    const count = await new Promise((resolveCount, rejectCount) => {
      const request = db.transaction("questions").objectStore("questions").count();
      request.onsuccess = () => resolveCount(request.result);
      request.onerror = () => rejectCount(request.error);
    });
    db.close();
    return count;
  })()`);

  await send("Network.emulateNetworkConditions", {
    offline: true,
    latency: 0,
    downloadThroughput: 0,
    uploadThroughput: 0,
  });
  const offlineLoaded = cdp.waitForEvent("Page.loadEventFired");
  await send("Page.navigate", { url: `${previewUrl}?qa=offline#/bank` });
  await offlineLoaded;
  await waitFor(cdp, `document.querySelector(".qcard")`, "offline question cards", 25000);
  await screenshot(cdp, "offline-bank-375.png");
  const offlineState = await evaluate(`(() => ({
    online: navigator.onLine,
    controlled: Boolean(navigator.serviceWorker.controller),
    questionCards: document.querySelectorAll(".qcard").length,
    hasOpenButton: Boolean(document.querySelector(".qcard-open")),
  }))()`);
  await evaluate(`document.querySelector(".qcard-open")?.click()`);
  await waitFor(cdp, `location.hash.startsWith("#/practice/")`, "offline practice route");
  await waitFor(cdp, `document.querySelector(".practice-page, .practice-question, .practice-shell, main")`, "offline practice page");
  await delay(500);
  await screenshot(cdp, "offline-practice-375.png");
  const offlinePractice = await evaluate(`(() => ({
    route: location.hash,
    title: document.querySelector("main h1")?.textContent.replace(/\\s+/g, " ").trim() || "",
    pageTextLength: document.querySelector("main")?.textContent.replace(/\\s+/g, " ").trim().length || 0,
  }))()`);
  report.offline = {
    onlineDatabaseQuestionCount: onlineDb,
    ...offlineState,
    practice: offlinePractice,
    bankScreenshot: "offline-bank-375.png",
    practiceScreenshot: "offline-practice-375.png",
  };

  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir())) &&
    resolvedProfile.includes("gaoshu-redesign-qa-")
  ) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
    } catch {
      // Chrome may keep a Crashpad report open for a short time.
    }
  }
}
