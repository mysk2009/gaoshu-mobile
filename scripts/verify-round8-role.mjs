// Round 8 · 角色切换验收
// 真 Chrome + Vite preview + 真实登录接口（本地 IndexedDB 用户表），不 mock 角色。
//
// 覆盖：
//   1. 管理员在运营页新建教师账号（真实写入本地用户表）
//   2. 教师用登录页登录 → 落在教师视图、底部导航第三项「教学」
//   3. 点「学生」→ 学生视图；点「老师」→ 教师视图，立即生效
//   4. 刷新后仍保持上次选的视图（gs_view_role）
//   5. 学生账号点「老师」→ 提示「当前账号不是教师」，不切换
//   6. 学生直接访问 /teacher → 教师页给出无权限提示，看不到教师功能
//   7. 学生手动把 gs_view_role 改成 teacher 再刷新 → 仍被解析回学生视图
//
// 用法：node scripts/verify-round8-role.mjs
// 产物：D:/_scratch/mobile-round8-qa/*.png + results.json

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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round8-qa";
const previewPort = Number(process.env.PREVIEW_PORT || 4188);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const mobileUa =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

const tag = Math.random().toString(36).slice(2, 7).toUpperCase();
const teacherAccount = {
  nickname: `验收老师${tag}`,
  password: "teacher123",
};
const studentAccount = {
  nickname: `验收学生${tag}`,
  password: "student123",
};

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // preview still starting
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
  await delay(500);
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

const setInputExpression = (selector, index, value) => `(() => {
  const input = document.querySelectorAll(${JSON.stringify(selector)})[${index}];
  if (!input) return false;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype, "value",
  ).set;
  setter.call(input, ${JSON.stringify(value)});
  input.dispatchEvent(new Event("input", { bubbles: true }));
  return true;
})()`;

async function fillInput(cdp, selector, index, value) {
  const ok = await cdp.evaluate(setInputExpression(selector, index, value));
  if (!ok) throw new Error(`Input not found: ${selector}[${index}]`);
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

const dockLabelsExpression = `Array.from(
  document.querySelectorAll(".mobile-dock-link span"),
).map((node) => node.textContent.trim())`;

async function snapshotState(cdp, label) {
  return cdp.evaluate(`(() => ({
    label: ${JSON.stringify(label)},
    pathname: location.pathname,
    viewRoleStored: localStorage.getItem("gs_view_role"),
    user: (() => {
      try { return JSON.parse(localStorage.getItem("gs_user") || "null"); }
      catch { return null; }
    })(),
    workbenchRole: document.querySelector("[data-role]")?.getAttribute("data-role") || "",
    dock: Array.from(document.querySelectorAll(".mobile-dock-link span"))
      .map((node) => node.textContent.trim()),
    topRoles: Array.from(document.querySelectorAll(".header-role-switch a"))
      .map((node) => ({
        text: node.textContent.trim(),
        active: node.classList.contains("is-active"),
      })),
    hasSubmitToTeacher: document.body.innerText.includes("提交给老师"),
    teacherTiles: Array.from(document.querySelectorAll(".wb-action-card strong"))
      .map((node) => node.textContent.trim()),
    toast: document.querySelector(".toast")?.textContent?.trim() || "",
  }))()`);
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

const results = {
  generatedAt: new Date().toISOString(),
  viewport,
  teacherAccount,
  studentAccount,
  steps: [],
};

// --- 构建 ---------------------------------------------------------------
const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
if (!process.env.SKIP_BUILD) {
  const build = spawnSync(process.execPath, [viteBin, "build"], {
    cwd: rootDir,
    stdio: "inherit",
  });
  if (build.status !== 0) throw new Error(`vite build failed: ${build.status}`);
}

// --- 起 preview + Chrome ------------------------------------------------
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

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round8-"));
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
    userAgent: mobileUa,
    platform: "Linux armv8l",
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
        sessionStorage.setItem("gs_admin", JSON.stringify("round8-admin"));
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  // 1. 管理员新建教师账号
  await navigate(cdp, "/admin/teacher-new");
  await waitFor(cdp, `document.querySelector(".admin-tool-form")`, "teacher-new form");
  await fillInput(cdp, ".admin-tool-form input", 0, teacherAccount.nickname);
  await fillInput(cdp, ".admin-tool-form input", 1, teacherAccount.password);
  await cdp.evaluate(`document.querySelector(".admin-tool-form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector(".admin-tool-message.is-ok")`, "teacher created");
  const createdText = await evaluate(`document.querySelector(".admin-tool-message.is-ok").textContent.trim()`);
  assert(createdText.includes(teacherAccount.nickname), `新建教师返回：${createdText}`);
  results.steps.push({
    name: "管理员新建教师账号",
    actual: createdText,
    screenshot: await capture(cdp, "00-create-teacher.png"),
  });

  // 2. 用真实登录接口登录教师账号
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n") && document.querySelector("#p")`, "login form");
  await fillInput(cdp, "#n", 0, teacherAccount.nickname);
  await fillInput(cdp, "#p", 0, teacherAccount.password);
  await cdp.evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector('.wb-role-teacher')`, "teacher workbench after login");
  const teacherLogin = await snapshotState(cdp, "教师登录后");
  assert(teacherLogin.pathname === "/home", `教师登录落点 ${teacherLogin.pathname}`);
  assert(JSON.stringify(teacherLogin.dock) === JSON.stringify(["首页", "题库", "教学", "我的"]),
    `教师底部导航 ${JSON.stringify(teacherLogin.dock)}`);
  assert(!teacherLogin.hasSubmitToTeacher, "教师界面出现了「提交给老师」");
  assert(teacherLogin.teacherTiles.includes("发布题库")
    && teacherLogin.teacherTiles.includes("班级看板")
    && teacherLogin.teacherTiles.includes("学生名单")
    && teacherLogin.teacherTiles.includes("讲评清单"),
  `教师工作台入口 ${JSON.stringify(teacherLogin.teacherTiles)}`);
  results.steps.push({
    name: "教师登录 → 教师视图",
    actual: teacherLogin,
    screenshot: await capture(cdp, "01-teacher-home.png"),
  });

  // 3. 点「学生」
  await cdp.evaluate(`document.querySelectorAll(".header-role-switch a")[0].click()`);
  await waitFor(cdp, `document.querySelector('.wb-role-student')`, "student view after switch");
  await delay(250);
  const studentView = await snapshotState(cdp, "教师点学生");
  assert(JSON.stringify(studentView.dock) === JSON.stringify(["首页", "题库", "练习", "我的"]),
    `学生底部导航 ${JSON.stringify(studentView.dock)}`);
  results.steps.push({
    name: "教师点「学生」→ 学生视图",
    actual: studentView,
    screenshot: await capture(cdp, "02-teacher-student-view.png"),
  });

  // 4. 点「老师」→ 教师视图
  await cdp.evaluate(`document.querySelectorAll(".header-role-switch a")[1].click()`);
  await waitFor(cdp, `document.querySelector('.wb-role-teacher')`, "teacher view after switch back");
  await delay(250);
  const teacherBack = await snapshotState(cdp, "教师点老师");
  assert(JSON.stringify(teacherBack.dock) === JSON.stringify(["首页", "题库", "教学", "我的"]),
    `切回教师底部导航 ${JSON.stringify(teacherBack.dock)}`);
  results.steps.push({
    name: "点「老师」→ 教师视图（立即生效）",
    actual: teacherBack,
    screenshot: await capture(cdp, "03-teacher-switch-back.png"),
  });

  // 5. 刷新后保持教师视图
  {
    const loaded = cdp.waitForEvent("Page.loadEventFired");
    await send("Page.reload", { ignoreCache: true });
    await loaded;
    await delay(700);
    await waitFor(cdp, `document.querySelector('.wb-role-teacher')`, "teacher view after reload");
    const persisted = await snapshotState(cdp, "刷新后");
    assert(persisted.viewRoleStored === JSON.stringify("teacher"),
      `gs_view_role=${persisted.viewRoleStored}`);
    assert(persisted.user?.role === "teacher", `登录用户角色 ${persisted.user?.role}`);
    results.steps.push({
      name: "刷新后保持教师视图",
      actual: persisted,
      screenshot: await capture(cdp, "04-teacher-after-refresh.png"),
    });
  }

  // 6. 退出教师，注册一个普通学生
  await navigate(cdp, "/settings");
  await waitFor(cdp, `Array.from(document.querySelectorAll("button")).some(
    (node) => node.textContent.trim() === "退出登录",
  )`, "logout button");
  await clickByText(cdp, "button", "退出登录");
  await waitFor(cdp, `location.pathname === "/" && !localStorage.getItem("gs_user")`, "logout");
  await navigate(cdp, "/login");
  await waitFor(cdp, `document.querySelector("#n")`, "login page after logout");
  await clickByText(cdp, "button", "注册");
  await waitFor(cdp, `document.querySelector("#c")`, "register form");
  await fillInput(cdp, "#n", 0, studentAccount.nickname);
  await fillInput(cdp, "#p", 0, studentAccount.password);
  await cdp.evaluate(`document.querySelector("form button[type=submit]").click()`);
  await waitFor(cdp, `document.querySelector('.wb-role-student')`, "student workbench after register");
  const studentLogin = await snapshotState(cdp, "学生登录后");
  assert(studentLogin.user?.role === "student", `注册角色 ${studentLogin.user?.role}`);
  assert(JSON.stringify(studentLogin.dock) === JSON.stringify(["首页", "题库", "练习", "我的"]),
    `学生底部导航 ${JSON.stringify(studentLogin.dock)}`);
  results.steps.push({
    name: "学生账号登录",
    actual: studentLogin,
    screenshot: await capture(cdp, "05-student-home.png"),
  });

  // 7. 学生点「老师」→ 提示，不切换
  await cdp.evaluate(`document.querySelectorAll(".header-role-switch a")[1].click()`);
  await waitFor(cdp, `document.querySelector(".toast")?.textContent?.includes("当前账号不是教师")`, "student blocked toast");
  const blocked = await snapshotState(cdp, "学生点老师");
  assert(blocked.pathname === "/home", `学生被拦后仍在 ${blocked.pathname}`);
  assert(blocked.workbenchRole === "student", `学生被拦后界面 ${blocked.workbenchRole}`);
  assert(JSON.stringify(blocked.dock) === JSON.stringify(["首页", "题库", "练习", "我的"]),
    `学生被拦后底部导航 ${JSON.stringify(blocked.dock)}`);
  assert(!blocked.topRoles.find((item) => item.text === "老师")?.active,
    "学生点老师后「老师」按钮被错误点亮");
  results.steps.push({
    name: "学生点「老师」→ 提示且不切换",
    actual: blocked,
    screenshot: await capture(cdp, "06-student-blocked.png"),
  });

  // 8. 学生直接访问 /teacher
  await navigate(cdp, "/teacher");
  await waitFor(cdp, `document.body.innerText.includes("教师账号由管理员创建")`, "teacher route guard");
  const guard = await snapshotState(cdp, "学生直接访问 /teacher");
  assert(guard.workbenchRole === "", "学生访问 /teacher 时仍渲染了工作台");
  results.steps.push({
    name: "学生直接访问 /teacher → 无权限提示",
    actual: guard,
    screenshot: await capture(cdp, "07-student-teacher-route-guard.png"),
  });

  // 9. 学生手动篡改本机视图偏好，刷新后仍回学生视图
  await evaluate(`localStorage.setItem("gs_view_role", JSON.stringify("teacher"))`);
  await navigate(cdp, "/home");
  await waitFor(cdp, `document.querySelector('.wb-role-student')`, "student after tampered preference");
  const tampered = await snapshotState(cdp, "篡改偏好后刷新");
  assert(tampered.user?.role === "student", `篡改后账号角色 ${tampered.user?.role}`);
  assert(tampered.workbenchRole === "student", `篡改后界面 ${tampered.workbenchRole}`);
  assert(JSON.stringify(tampered.dock) === JSON.stringify(["首页", "题库", "练习", "我的"]),
    `篡改后底部导航 ${JSON.stringify(tampered.dock)}`);
  results.steps.push({
    name: "学生篡改偏好 → 仍解析回学生视图",
    actual: tampered,
    screenshot: await capture(cdp, "08-student-tampered-preference.png"),
  });

  results.ok = true;
  writeFileSync(join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results, null, 2));
  console.log(`\n截图与结果已写入：${artifactDir}`);
} catch (error) {
  results.ok = false;
  results.error = error?.stack || String(error);
  writeFileSync(join(artifactDir, "results.json"), JSON.stringify(results, null, 2));
  console.error(results.error);
  process.exitCode = 1;
} finally {
  try { cdp?.socket?.close(); } catch {}
  stopProcess(chrome);
  stopProcess(preview);
  try { rmSync(profileDir, { recursive: true, force: true }); } catch {}
}
