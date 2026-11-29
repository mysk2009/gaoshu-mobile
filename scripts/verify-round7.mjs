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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round7-qa";
const previewPort = Number(process.env.PREVIEW_PORT || 4187);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const viewport = { width: 390, height: 844 };
const normalUa =
  "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const appUa = `${normalUa} GaoshuTikuApp/1.0`;
const student = {
  user_id: "round7-qa-student",
  nickname: "测试学生",
  role: "student",
  token: "round7-student-token",
};
const nonProfileRoutes = [
  "/home",
  "/bank",
  "/practice/start",
  "/books/wrong",
  "/settings",
  "/guide",
  "/login",
];

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function waitForHttp(url, timeoutMs = 20000) {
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

async function waitForFile(path, timeoutMs = 20000) {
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

  function waitForEvent(method, timeoutMs = 20000) {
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

async function navigate(cdp, route, standalone = false) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  if (standalone) url.searchParams.set("qa_standalone", "1");
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(600);
}

async function waitFor(cdp, expression, label, timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function captureViewport(cdp, filename) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  });
  writeFileSync(join(artifactDir, filename), Buffer.from(shot.data, "base64"));
}

const stateExpression = `(() => {
  const entry = document.querySelector("[data-install-entry='manual']");
  const rect = entry?.getBoundingClientRect();
  const visible = Boolean(
    entry
    && rect.width > 1
    && rect.height > 1
    && getComputedStyle(entry).display !== "none"
    && getComputedStyle(entry).visibility !== "hidden"
  );
  return {
    pathname: location.pathname,
    userAgent: navigator.userAgent,
    standaloneMatches: matchMedia("(display-mode: standalone)").matches,
    appUaMatches: /GaoshuTikuApp/i.test(navigator.userAgent),
    dismissed: localStorage.getItem("gs_install_prompt_dismissed"),
    entryCount: document.querySelectorAll("[data-install-entry='manual']").length,
    anyInstallEntryCount: document.querySelectorAll(".install-entry, .install-app-button").length,
    entryVisible: visible,
    entryRect: rect ? {
      left: +rect.left.toFixed(2),
      top: +rect.top.toFixed(2),
      right: +rect.right.toFixed(2),
      bottom: +rect.bottom.toFixed(2),
      width: +rect.width.toFixed(2),
      height: +rect.height.toFixed(2),
    } : null,
    modalCount: document.querySelectorAll(".install-guide-modal").length,
    closeButtonCount: document.querySelectorAll(".install-guide-modal .modal-close").length,
    scrollY: +scrollY.toFixed(2),
  };
})()`;

async function scrollToBottom(cdp) {
  await cdp.evaluate(`(async () => {
    for (let index = 0; index < 4; index += 1) {
      window.scrollTo(0, document.documentElement.scrollHeight);
      await new Promise((done) => setTimeout(done, 160));
    }
  })()`);
}

async function setScenario(cdp, { userAgent, clearDismissed = true }) {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent,
    platform: "Linux armv8l",
  });
  if (clearDismissed) {
    await cdp.evaluate(`localStorage.removeItem("gs_install_prompt_dismissed")`);
  }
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

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round7-"));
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
const report = {
  generatedAt: new Date().toISOString(),
  viewport,
  scenarios: {},
  otherPages: [],
};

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
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
        localStorage.removeItem("gs_install_prompt_dismissed");
        localStorage.setItem("gs_user", ${JSON.stringify(JSON.stringify(student))});
      } catch {}
      const nativeMatchMedia = window.matchMedia.bind(window);
      const standaloneQa = new URL(location.href).searchParams.get("qa_standalone") === "1";
      window.matchMedia = (query) => {
        if (standaloneQa && query.includes("(display-mode: standalone)")) {
          return {
            matches: true,
            media: query,
            onchange: null,
            addEventListener() {},
            removeEventListener() {},
            addListener() {},
            removeListener() {},
            dispatchEvent() { return false; },
          };
        }
        return nativeMatchMedia(query);
      };
      if (standaloneQa) {
        try {
          Object.defineProperty(navigator, "standalone", {
            configurable: true,
            get: () => true,
          });
        } catch {}
      }
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  await setScenario(cdp, { userAgent: normalUa });
  for (const route of nonProfileRoutes) {
    await navigate(cdp, route);
    await waitFor(cdp, `document.querySelector("main.page")`, `${route} page`);
    await delay(250);
    const state = await evaluate(stateExpression);
    report.otherPages.push({
      route,
      installEntryCount: state.entryCount,
      anyInstallEntryCount: state.anyInstallEntryCount,
    });
  }

  await setScenario(cdp, { userAgent: normalUa });
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector(".profile-page .book-entry-row")`, "profile content");
  await waitFor(
    cdp,
    `document.querySelector("[data-install-entry='manual']")`,
    "normal browser install entry",
  );
  await scrollToBottom(cdp);
  report.scenarios.normal = await evaluate(stateExpression);
  await captureViewport(cdp, "profile-normal-390x844.png");

  await evaluate(`document.querySelector("[data-install-entry='manual']").click()`);
  await waitFor(
    cdp,
    `document.querySelector(".install-guide-modal")`,
    "install guide modal",
  );
  report.scenarios.normalGuide = await evaluate(stateExpression);
  await captureViewport(cdp, "profile-normal-guide-390x844.png");

  await evaluate(`document.querySelector(".install-guide-modal .modal-close").click()`);
  await waitFor(
    cdp,
    `!document.querySelector("[data-install-entry='manual']")`,
    "entry hidden after dismissal",
  );
  report.scenarios.afterDismiss = await evaluate(stateExpression);

  await setScenario(cdp, { userAgent: appUa });
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector(".profile-page .book-entry-row")`, "App UA profile");
  await waitFor(
    cdp,
    `!document.querySelector("[data-install-entry='manual']")`,
    "App UA hidden entry",
  );
  await scrollToBottom(cdp);
  report.scenarios.appUa = await evaluate(stateExpression);
  await captureViewport(cdp, "profile-app-ua-390x844.png");

  await setScenario(cdp, { userAgent: normalUa });
  await send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: [{ name: "display-mode", value: "standalone" }],
  });
  await navigate(cdp, "/me", true);
  await waitFor(cdp, `document.querySelector(".profile-page .book-entry-row")`, "standalone profile");
  await waitFor(
    cdp,
    `!document.querySelector("[data-install-entry='manual']")`,
    "standalone hidden entry",
  );
  await scrollToBottom(cdp);
  report.scenarios.standalone = await evaluate(stateExpression);
  await captureViewport(cdp, "profile-standalone-390x844.png");
  await send("Emulation.setEmulatedMedia", { media: "", features: [] });

  report.summary = {
    screenshotCount: 4,
    nonProfilePageCount: report.otherPages.length,
    nonProfileInstallEntryCount: report.otherPages.reduce(
      (sum, page) => sum + page.installEntryCount,
      0,
    ),
    normalEntryCount: report.scenarios.normal.entryCount,
    normalEntryVisible: report.scenarios.normal.entryVisible,
    normalGuideModalCount: report.scenarios.normalGuide.modalCount,
    normalGuideCloseButtonCount: report.scenarios.normalGuide.closeButtonCount,
    dismissedValue: report.scenarios.afterDismiss.dismissed,
    dismissedEntryCount: report.scenarios.afterDismiss.entryCount,
    appUaEntryCount: report.scenarios.appUa.entryCount,
    appUaDetected: report.scenarios.appUa.appUaMatches,
    standaloneEntryCount: report.scenarios.standalone.entryCount,
    standaloneDetected: report.scenarios.standalone.standaloneMatches,
  };

  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report.summary, null, 2));

  const failures = [
    report.summary.nonProfileInstallEntryCount === 0,
    report.summary.normalEntryCount === 1,
    report.summary.normalEntryVisible,
    report.summary.normalGuideModalCount === 1,
    report.summary.normalGuideCloseButtonCount === 1,
    report.summary.dismissedValue === "1",
    report.summary.dismissedEntryCount === 0,
    report.summary.appUaEntryCount === 0,
    report.summary.appUaDetected,
    report.summary.standaloneEntryCount === 0,
    report.summary.standaloneDetected,
  ].filter((passed) => !passed);
  if (failures.length) process.exitCode = 2;
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-mobile-round7-")
  ) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
    } catch {
      // Chrome can briefly keep a Crashpad handle open.
    }
  }
  setTimeout(() => process.exit(process.exitCode || 0), 0);
}
