// Round 12: zero-attempt profile, permanent admin entry, account promotion.
// Usage: node scripts/verify-round12.mjs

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
const artifactDir = process.env.QA_DIR || join(rootDir, ".qa", "mobile-round12-final");
const previewPort = Number(process.env.PREVIEW_PORT || 4192);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const account = { nickname: "laoshi2026", password: "laoshi2026" };
const adminPassword = "round12-admin";

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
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
  await delay(450);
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

const setInputExpression = (selector, value) => `(() => {
  const input = document.querySelector(${JSON.stringify(selector)});
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype, "value",
  ).set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function fillInput(cdp, selector, value) {
  const ok = await cdp.evaluate(setInputExpression(selector, value));
  if (!ok) throw new Error(`Input not found: ${selector}`);
}

async function clickByText(cdp, selector, text) {
  const ok = await cdp.evaluate(`(() => {
    const el = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .find((item) => item.textContent.trim() === ${JSON.stringify(text)});
    if (!el) return false;
    el.click();
    return true;
  })()`);
  if (!ok) throw new Error(`Clickable not found: ${selector} "${text}"`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

async function readLocalUser(cdp, nickname) {
  return cdp.evaluate(`(async () => {
    const db = await new Promise((resolveOpen, rejectOpen) => {
      const request = indexedDB.open("gaoshu");
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    const value = await new Promise((resolveRead, rejectRead) => {
      const request = db.transaction("meta", "readonly")
        .objectStore("meta").get("localUsers");
      request.onsuccess = () => resolveRead(request.result?.value || []);
      request.onerror = () => rejectRead(request.error);
    });
    const user = value.find((item) => item.nickname === ${JSON.stringify(nickname)});
    return user ? {
      user_id: user.user_id,
      nickname: user.nickname,
      role: user.role || "student",
      password_hash_present: Boolean(user.password_hash),
    } : null;
  })()`);
}

async function readLevelRows(cdp) {
  return cdp.evaluate(`(() => ({
    rows: Array.from(document.querySelectorAll(".profile-level-row")).map((row) => ({
      level: Number(row.dataset.level),
      correctRate: row.dataset.correctRate,
      text: Array.from(row.querySelectorAll("span")).at(-1)?.textContent.trim() || "",
      width: row.querySelector(".mastery-fill")?.style.width || "",
    })),
    hasNaN: document.body.innerText.includes("NaN"),
  }))()`);
}

async function seedLevelOneAttempts(cdp) {
  return cdp.evaluate(`(async () => {
    const userId = JSON.parse(localStorage.getItem("gs_user") || "null")?.user_id;
    const db = await new Promise((resolveOpen, rejectOpen) => {
      const request = indexedDB.open("gaoshu");
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    const questions = await new Promise((resolveRead, rejectRead) => {
      const request = db.transaction("questions", "readonly")
        .objectStore("questions").getAll();
      request.onsuccess = () => resolveRead(request.result || []);
      request.onerror = () => rejectRead(request.error);
    });
    const question = questions.find((item) => Number(item.level) === 1)
      || questions.find((item) => Number.isInteger(Number(item.level)));
    if (!question) throw new Error("没有可用于验证的题目");
    const transaction = db.transaction("attempts", "readwrite");
    const store = transaction.objectStore("attempts");
    const now = Date.now();
    store.add({
      userId,
      questionId: question.id,
      result: "right",
      errorType: "none",
      seconds: 20,
      viewedSolution: 0,
      source: "round12-qa",
      createdAt: new Date(now).toISOString(),
    });
    store.add({
      userId,
      questionId: question.id,
      result: "wrong",
      errorType: "calc",
      seconds: 30,
      viewedSolution: 1,
      source: "round12-qa",
      createdAt: new Date(now + 1).toISOString(),
    });
    await new Promise((resolveDone, rejectDone) => {
      transaction.oncomplete = resolveDone;
      transaction.onerror = () => rejectDone(transaction.error);
    });
    return { question_id: question.id, level: Number(question.level), attempts: 2 };
  })()`);
}

const results = {
  generatedAt: new Date().toISOString(),
  viewport,
  account,
  adminPassword,
  steps: [],
};

const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
if (!process.env.SKIP_BUILD) {
  const build = spawnSync(process.execPath, [viteBin, "build"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (build.status !== 0) throw new Error(`vite build failed: ${build.status}`);
}

const preview = spawn(
  process.execPath,
  [
    viteBin, "preview",
    "--host", "127.0.0.1",
    "--port", String(previewPort),
    "--strictPort",
  ],
  { cwd: rootDir, windowsHide: true, stdio: "ignore" },
);

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round12-"));
const chrome = spawn(
  chromePath,
  [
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
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
      + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
    platform: "Linux armv8l",
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try { localStorage.setItem("gs_disclaimer_ok", new Date().toISOString()); } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  // Register the exact account reported by the user.
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n")`, "login form");
  await clickByText(cdp, "button", "注册");
  await waitFor(cdp, `document.querySelector("#c")`, "register form");
  await fillInput(cdp, "#n", account.nickname);
  await fillInput(cdp, "#p", account.password);
  await cdp.evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".wb-role-student")`, "student home after register");

  const studentHome = await evaluate(`(() => {
    const entry = document.querySelector(".header-admin-entry");
    const rect = entry?.getBoundingClientRect();
    return {
      role: document.querySelector("[data-role]")?.getAttribute("data-role"),
      nickname: JSON.parse(localStorage.getItem("gs_user") || "null")?.nickname,
      warningVisible: document.body.innerText.includes(
        "当前账号是学生账号。教师账号需要管理员在管理页创建。",
      ),
      adminEntry: entry ? {
        text: entry.textContent.trim(),
        visible: getComputedStyle(entry).display !== "none" && rect.width > 0 && rect.height > 0,
        left: Math.round(rect.left),
        right: Math.round(rect.right),
        viewportWidth: window.innerWidth,
      } : null,
    };
  })()`);
  assert(studentHome.role === "student", `注册后视图 ${studentHome.role}`);
  assert(studentHome.warningVisible, "没有显示学生账号说明");
  assert(studentHome.adminEntry?.text === "管理员", "学生首页没有管理员入口文字");
  assert(studentHome.adminEntry.visible, "管理员入口不可见");
  assert(studentHome.adminEntry.left >= 0
    && studentHome.adminEntry.right <= studentHome.adminEntry.viewportWidth,
  `管理员入口越界 ${JSON.stringify(studentHome.adminEntry)}`);
  results.steps.push({
    name: "学生首页：说明 + 管理员入口",
    actual: studentHome,
    screenshot: await capture(cdp, "02-student-admin-entry.png"),
  });

  // Zero attempts: all six difficulty rows must be null and render em dashes.
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelectorAll(".profile-level-row").length === 6`, "six level rows");
  await delay(550);
  await evaluate(`(() => {
    const heading = Array.from(document.querySelectorAll(".side-title"))
      .find((node) => node.textContent.includes("各难度正确率"));
    heading?.scrollIntoView({ block: "start" });
  })()`);
  await delay(250);
  const zeroRows = await readLevelRows(cdp);
  assert(zeroRows.rows.length === 6, `难度行数 ${zeroRows.rows.length}`);
  assert(zeroRows.rows.every((row) => row.correctRate === ""), "仍存在非 null 的零作答字段");
  assert(zeroRows.rows.every((row) => row.text === "—"), "零作答行未全部显示 —");
  assert(zeroRows.rows.every((row) => row.width === "0%"), "零作答进度条宽度不是 0%");
  assert(!zeroRows.hasNaN, "新用户档案出现了 NaN");
  results.steps.push({
    name: "新用户六档正确率",
    actual: zeroRows,
    screenshot: await capture(cdp, "01-profile-zero-attempts.png"),
  });

  // A level with two attempts (one right, one wrong) must render 50%.
  const seeded = await seedLevelOneAttempts(cdp);
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelectorAll(".profile-level-row").length === 6`, "six level rows after attempts");
  await delay(650);
  const attemptedRows = await readLevelRows(cdp);
  const attempted = attemptedRows.rows.find((row) => row.level === seeded.level);
  assert(attempted?.correctRate === "0.5", `做过难度字段 ${JSON.stringify(attempted)}`);
  assert(attempted.text === "50%" && attempted.width === "50%", `做过难度渲染 ${JSON.stringify(attempted)}`);
  assert(!attemptedRows.hasNaN, "有作答档案出现了 NaN");
  results.steps.push({
    name: "做过题后对应难度正确率",
    actual: { seeded, rows: attemptedRows },
  });

  // Student can reach /admin, but AdminGate must ask for the password first.
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector(".header-admin-entry")`, "admin header entry");
  await cdp.evaluate(`document.querySelector(".header-admin-entry").click()`);
  await waitFor(cdp, `document.querySelector(".admin-gate-form input")`, "admin password gate");
  assert(await evaluate(`location.pathname === "/admin"`), "管理员入口没有进入 /admin");
  assert(await evaluate(`document.body.innerText.includes("需要管理员口令")`), "未显示管理员口令提示");
  results.steps.push({
    name: "学生点击管理员入口：先过口令门",
    actual: await evaluate(`({ pathname: location.pathname, heading: document.querySelector(".h1")?.textContent.trim() })`),
    screenshot: await capture(cdp, "03-admin-gate.png"),
  });

  await fillInput(cdp, ".admin-gate-form input", adminPassword);
  await cdp.evaluate(`document.querySelector(".admin-gate-form .btn-primary").click()`);
  await waitFor(cdp, `document.querySelector('[data-testid="promote-teacher-form"]')`, "account promotion form");

  const beforeRecord = await readLocalUser(cdp, account.nickname);
  assert(beforeRecord?.role === "student", `升级前角色 ${beforeRecord?.role}`);
  await fillInput(cdp, 'input[name="nickname"]', account.nickname);
  await fillInput(cdp, 'input[name="adminToken"]', adminPassword);
  await cdp.evaluate(`document.querySelector('[data-testid="promote-teacher-form"] button[type=submit]').click()`);
  await waitFor(cdp, `document.querySelector(".admin-tool-message.is-ok")`, "promotion success message");
  const afterRecord = await readLocalUser(cdp, account.nickname);
  assert(afterRecord?.role === "teacher", `升级后角色 ${afterRecord?.role}`);
  assert(beforeRecord.user_id === afterRecord.user_id, "升级过程改掉了 user_id");
  const promotionMessage = await evaluate(`document.querySelector(".admin-tool-message.is-ok").textContent.trim()`);
  await evaluate(`document.querySelector(".admin-tool-message.is-ok")
    .scrollIntoView({ block: "center" })`);
  await delay(200);
  results.steps.push({
    name: "管理员升级已有账号",
    actual: { beforeRecord, afterRecord, promotionMessage },
    screenshot: await capture(cdp, "04-admin-promote-user.png"),
  });

  // Log out and prove the same account now enters the teacher workbench.
  await navigate(cdp, "/settings");
  await waitFor(cdp, `Array.from(document.querySelectorAll("button")).some(
    (node) => node.textContent.trim() === "退出登录",
  )`, "logout button");
  await clickByText(cdp, "button", "退出登录");
  await waitFor(cdp, `location.pathname === "/" && !localStorage.getItem("gs_user")`, "logout");
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n")`, "login after promotion");
  await fillInput(cdp, "#n", account.nickname);
  await fillInput(cdp, "#p", account.password);
  await cdp.evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".wb-role-teacher")`, "teacher home after promotion");
  const teacherHome = await evaluate(`(() => ({
    pathname: location.pathname,
    role: document.querySelector("[data-role]")?.getAttribute("data-role"),
    user: JSON.parse(localStorage.getItem("gs_user") || "null"),
    dock: Array.from(document.querySelectorAll(".mobile-dock-link span"))
      .map((node) => node.textContent.trim()),
    tiles: Array.from(document.querySelectorAll(".wb-action-card strong"))
      .map((node) => node.textContent.trim()),
  }))()`);
  assert(teacherHome.role === "teacher", `升级账号登录视图 ${teacherHome.role}`);
  assert(teacherHome.user?.role === "teacher", `升级账号登录角色 ${teacherHome.user?.role}`);
  assert(teacherHome.tiles.includes("发布题库") && teacherHome.tiles.includes("班级看板"),
    `教师入口 ${JSON.stringify(teacherHome.tiles)}`);
  results.steps.push({
    name: "升级账号重新登录：教师工作台",
    actual: teacherHome,
    screenshot: await capture(cdp, "05-teacher-home-after-promotion.png"),
  });

  results.ok = true;
  writeFileSync(join(artifactDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
  console.log(`\n截图与结果已写入：${artifactDir}`);
} catch (error) {
  results.ok = false;
  results.error = error?.stack || String(error);
  writeFileSync(join(artifactDir, "results.json"), `${JSON.stringify(results, null, 2)}\n`);
  console.error(results.error);
  process.exitCode = 1;
} finally {
  try { cdp?.socket?.close(); } catch {}
  stopProcess(chrome);
  stopProcess(preview);
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
