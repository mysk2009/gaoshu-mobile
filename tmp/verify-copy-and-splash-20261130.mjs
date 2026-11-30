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
const evidenceDir = join(rootDir, "tmp", "evidence");
const chromePath = process.env.CHROME_PATH
  || "C:/Program Files/Google/Chrome/Application/chrome.exe";
const appUrl = process.env.APP_URL || "http://127.0.0.1:5173/";
const formulaId = "GS1-00-0040";
const plainId = "GS1-04-9397";
const viewports = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
];

mkdirSync(evidenceDir, { recursive: true });

const wait = (ms) => new Promise((done) => setTimeout(done, ms));

function stopProcess(child) {
  if (!child?.pid) return;
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    windowsHide: true,
    stdio: "ignore",
  });
}

async function connectCdp(port) {
  let target;
  for (let index = 0; index < 300; index += 1) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`)
        .then((response) => response.json());
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {
      // Chrome is still starting.
    }
    await wait(80);
  }
  if (!target) throw new Error("No Chrome page target");

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", resolveOpen, { once: true });
    socket.addEventListener("error", rejectOpen, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const waiters = new Map();
  const listeners = new Map();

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
    for (const listener of listeners.get(message.method) || []) listener(message.params);
    const eventWaiters = waiters.get(message.method);
    if (eventWaiters?.length) eventWaiters.shift().resolve(message.params);
  });

  const send = (method, params = {}) => new Promise((resolveSend, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve: resolveSend, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });

  const waitForEvent = (method, timeoutMs = 30000) => new Promise((resolveEvent, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`Timed out waiting for ${method}`)),
      timeoutMs,
    );
    if (!waiters.has(method)) waiters.set(method, []);
    waiters.get(method).push({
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
        response.exceptionDetails.exception?.description
          || response.exceptionDetails.text,
      );
    }
    return response.result.value;
  };

  return { socket, send, waitForEvent, evaluate };
}

async function setViewport(cdp, viewport) {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) "
      + "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 "
      + "Mobile Safari/537.36",
    platform: "Linux armv8l",
  });
  await cdp.send("Emulation.setTouchEmulationEnabled", {
    enabled: true,
    maxTouchPoints: 5,
  });
  await cdp.send("Emulation.setDeviceMetricsOverride", {
    width: viewport.width,
    height: viewport.height,
    deviceScaleFactor: 1,
    mobile: true,
  });
}

async function navigate(cdp, path) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(path, appUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await wait(300);
}

async function waitFor(cdp, expression, label, timeoutMs = 30000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function screenshot(cdp, filename) {
  const result = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  });
  writeFileSync(join(evidenceDir, filename), Buffer.from(result.data, "base64"));
}

function assert(condition, message) {
  if (!condition) throw new Error(`Assertion failed: ${message}`);
}

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-copy-splash-"));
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
  appUrl,
], { windowsHide: true, stdio: "ignore" });

let cdp;
try {
  const portFile = join(profileDir, "DevToolsActivePort");
  for (let index = 0; index < 300 && !existsSync(portFile); index += 1) {
    await wait(80);
  }
  if (!existsSync(portFile)) throw new Error("Chrome DevTools port was not created");
  const port = readFileSync(portFile, "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(port);

  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  await cdp.send("Network.enable");
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
      } catch {}
    })();`,
  });

  const report = {
    generatedAt: new Date().toISOString(),
    appUrl,
    splash: [],
    folded: [],
    restore: null,
  };

  await cdp.send("Network.setBlockedURLs", {
    urls: ["*src/main.jsx*"],
  });
  for (const viewport of viewports) {
    await setViewport(cdp, viewport);
    await navigate(cdp, "/");
    await waitFor(cdp, 'document.querySelector(".boot-splash-mark")', "boot splash");
    await wait(1450);

    const metrics = await cdp.evaluate(`(() => {
      const mark = document.querySelector(".boot-splash-mark");
      const stage = mark.parentElement;
      const splash = document.getElementById("boot-splash");
      const path = mark.querySelector("path");
      const center = (element) => {
        const rect = element.getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      };
      const markCenter = center(mark);
      const stageCenter = center(stage);
      const splashCenter = center(splash);
      const pathCenter = center(path);
      return {
        viewport: { width: innerWidth, height: innerHeight },
        markCenter,
        stageCenter,
        splashCenter,
        pathCenter,
        stageDelta: {
          x: Math.abs(markCenter.x - stageCenter.x),
          y: Math.abs(markCenter.y - stageCenter.y),
        },
        splashDelta: {
          x: Math.abs(markCenter.x - splashCenter.x),
          y: Math.abs(markCenter.y - splashCenter.y),
        },
        pathDelta: {
          x: Math.abs(pathCenter.x - markCenter.x),
          y: Math.abs(pathCenter.y - markCenter.y),
        },
        background: getComputedStyle(splash).backgroundColor,
        animationDuration: getComputedStyle(path).animationDuration,
        transitionDuration: getComputedStyle(splash).transitionDuration,
      };
    })()`);
    const dimensions = `${viewport.width}x${viewport.height}`;
    await screenshot(cdp, `splash-${dimensions}.png`);
    report.splash.push({ ...metrics, screenshot: `tmp/evidence/splash-${dimensions}.png` });
    assert(metrics.stageDelta.x <= 1 && metrics.stageDelta.y <= 1, "mark is not centered in stage");
    assert(metrics.splashDelta.x <= 1 && metrics.splashDelta.y <= 1, "mark is not centered in splash");
    assert(metrics.pathDelta.x <= 1 && metrics.pathDelta.y <= 1, "drawn symbol is not centered in mark");
    assert(metrics.background === "rgb(243, 245, 244)", "splash background changed");
    assert(metrics.animationDuration === "1.2s", "draw animation duration changed");
  }

  await cdp.send("Network.setBlockedURLs", { urls: [] });
  await cdp.send("Network.disable");
  await cdp.send("Network.enable");
  await setViewport(cdp, viewports[1]);
  await navigate(cdp, "/login");
  await waitFor(cdp, 'document.querySelector("#n")', "login form");
  const session = await cdp.evaluate(`(async () => {
    const api = await import("/src/lib/api.js?copy-splash-register=1");
    const user = await api.register(
      "验收学生" + String(Date.now()).slice(-6),
      "qa1234"
    );
    localStorage.setItem("gs_user", JSON.stringify(user));
    return user;
  })()`);
  const userId = session.user_id;
  report.account = {
    userId,
    nickname: session.nickname,
  };
  await navigate(cdp, "/settings");
  try {
    await waitFor(cdp, 'document.querySelector(".settings-hub")', "settings page");
  } catch (error) {
    const debug = await cdp.evaluate(`(() => ({
      href: location.href,
      title: document.title,
      bodyText: document.body.innerText.slice(0, 1200),
      rootHtml: document.getElementById("root")?.innerHTML.slice(0, 1600) || "",
    }))()`);
    throw new Error(`${error.message}\n${JSON.stringify(debug, null, 2)}`);
  }
  await cdp.evaluate(`(async () => {
    const api = await import("/src/lib/api.js?copy-splash-setup=1");
    await api.unhideQuestion(${JSON.stringify(formulaId)}, ${JSON.stringify(userId)});
    await api.unhideQuestion(${JSON.stringify(plainId)}, ${JSON.stringify(userId)});
    await api.hideQuestion(${JSON.stringify(formulaId)}, ${JSON.stringify(userId)});
    await api.hideQuestion(${JSON.stringify(plainId)}, ${JSON.stringify(userId)});
  })()`);

  for (const viewport of viewports) {
    await setViewport(cdp, viewport);
    await navigate(cdp, "/settings");
    await waitFor(
      cdp,
      'document.querySelectorAll(".settings-hidden-item").length === 2',
      "two folded questions",
    );
    await waitFor(cdp, 'document.querySelector(".settings-hidden-item .katex")', "formula preview");

    const metrics = await cdp.evaluate(`(() => {
      const items = Array.from(document.querySelectorAll(".settings-hidden-item"));
      const viewportWidth = innerWidth;
      return {
        viewport: { width: viewportWidth, height: innerHeight },
        documentWidth: document.documentElement.scrollWidth,
        horizontalOverflow: document.documentElement.scrollWidth > viewportWidth + 1,
        items: items.map((item) => {
          const button = item.querySelector(".settings-hidden-restore");
          const meta = item.querySelector(".settings-hidden-meta");
          const stem = item.querySelector(".settings-hidden-stem");
          const buttonRect = button.getBoundingClientRect();
          const itemRect = item.getBoundingClientRect();
          return {
            id: item.querySelector(".settings-hidden-id")?.textContent.trim() || "",
            metaText: meta?.textContent.replace(/\\s+/g, " ").trim() || "",
            previewText: stem?.textContent.replace(/\\s+/g, " ").trim() || "",
            hasFormula: Boolean(stem?.querySelector(".katex")),
            buttonText: button.textContent.trim(),
            buttonVisible: buttonRect.width > 0
              && buttonRect.height > 0
              && buttonRect.right <= viewportWidth + 1
              && buttonRect.left >= itemRect.left - 1,
            itemWithinViewport: itemRect.left >= -1 && itemRect.right <= viewportWidth + 1,
          };
        }),
      };
    })()`);
    const dimensions = `${viewport.width}x${viewport.height}`;
    await screenshot(cdp, `folded-${dimensions}.png`);
    report.folded.push({ ...metrics, screenshot: `tmp/evidence/folded-${dimensions}.png` });

    assert(metrics.items.length === 2, "expected two folded question cards");
    assert(!metrics.horizontalOverflow, `horizontal overflow at ${dimensions}`);
    assert(metrics.items.every((item) => item.itemWithinViewport), "folded card exceeds viewport");
    assert(metrics.items.every((item) => item.buttonVisible), "restore button is not visible");
    assert(metrics.items.every((item) => /L[0-5]/.test(item.metaText)), "difficulty is missing");
    assert(metrics.items.every((item) => /选择题|填空题|计算题|证明题/.test(item.metaText)), "type is missing");
    assert(metrics.items.some((item) => item.hasFormula), "formula preview is missing");
  }

  await setViewport(cdp, viewports[1]);
  await navigate(cdp, "/settings");
  await waitFor(
    cdp,
    'document.querySelectorAll(".settings-hidden-item").length === 2',
    "folded questions before restore",
  );
  const beforeRestore = await cdp.evaluate(`(async () => {
    const api = await import("/src/lib/api.js?copy-splash-before=1");
    const query = await api.questions({
      user_id: ${JSON.stringify(userId)},
      page: 1,
      size: 20,
      q: "一致有界可测函数列"
    });
    return { count: document.querySelectorAll(".settings-hidden-item").length, bankTotal: query.total };
  })()`);
  await cdp.evaluate(`(() => {
    const item = Array.from(document.querySelectorAll(".settings-hidden-item"))
      .find((node) => node.querySelector(".settings-hidden-id")?.textContent.trim()
        === ${JSON.stringify(formulaId)});
    item?.querySelector(".settings-hidden-restore")?.click();
  })()`);
  await waitFor(
    cdp,
    'document.querySelectorAll(".settings-hidden-item").length === 1',
    "folded question removal after restore",
  );
  await wait(250);
  const afterRestore = await cdp.evaluate(`(async () => {
    const api = await import("/src/lib/api.js?copy-splash-after=1");
    const profile = await api.profile(${JSON.stringify(userId)});
    const query = await api.questions({
      user_id: ${JSON.stringify(userId)},
      page: 1,
      size: 20,
      q: "一致有界可测函数列"
    });
    return {
      count: document.querySelectorAll(".settings-hidden-item").length,
      hiddenIds: (profile.hidden || []).map((item) => item.id),
      bankTotal: query.total,
      bankIds: (query.items || []).map((item) => item.id),
    };
  })()`);
  await screenshot(cdp, "folded-after-restore-390x844.png");
  report.restore = {
    before: beforeRestore,
    after: afterRestore,
    screenshot: "tmp/evidence/folded-after-restore-390x844.png",
  };
  assert(beforeRestore.count === 2 && beforeRestore.bankTotal === 0, "question should begin folded");
  assert(afterRestore.count === 1, "restored card should leave folded list");
  assert(!afterRestore.hiddenIds.includes(formulaId), "restored id remains folded");
  assert(afterRestore.bankTotal === 1 && afterRestore.bankIds.includes(formulaId), "question did not return to bank");

  writeFileSync(
    join(evidenceDir, "copy-and-splash-report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-copy-splash-")
  ) {
    try {
      await wait(500);
      rmSync(resolvedProfile, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 });
    } catch (error) {
      console.warn(`Temporary Chrome profile left in place: ${resolvedProfile}`);
      console.warn(error.message);
    }
  }
}
