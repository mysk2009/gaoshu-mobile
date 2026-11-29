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
const artifactDir = join(rootDir, ".qa", process.env.QA_NAME || "mobile-fix-final");
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4173);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const widths = (process.env.QA_WIDTHS || "375,414,1280")
  .split(",")
  .map(Number);

mkdirSync(artifactDir, { recursive: true });

function wait(ms) {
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
    await wait(150);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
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

  function waitForEvent(method, timeoutMs = 15000) {
    return new Promise((resolveEvent, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`Timed out waiting for ${method}`)),
        timeoutMs,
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
        response.exceptionDetails.exception?.description ||
          response.exceptionDetails.text,
      );
    }
    return response.result.value;
  }

  return { socket, send, evaluate, waitForEvent };
}

async function navigate(cdp, url) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const nextUrl = new URL(url);
  nextUrl.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: nextUrl.href });
  await loaded;
  await wait(700);
}

async function waitFor(cdp, expression, label, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await wait(100);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function screenshot(cdp, path) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  writeFileSync(path, Buffer.from(shot.data, "base64"));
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
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-fix-"));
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
  const { send, evaluate } = cdp;

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date(Date.now() + 86400000).toISOString());
      } catch {}
    })();`,
  });
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `document.addEventListener("DOMContentLoaded", () => {
      const style = document.createElement("style");
      style.textContent = \`
        *, *::before, *::after {
          animation: none !important;
          transition: none !important;
          caret-color: transparent !important;
        }
      \`;
      document.head.append(style);
    });`,
  });

  const report = [];
  for (const width of widths) {
    const height = width >= 1000 ? 900 : 980;
    const mobileEmulation = width < 600;
    await send("Emulation.setUserAgentOverride", {
      userAgent: mobileEmulation
        ? "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36"
        : "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
      platform: mobileEmulation ? "Linux armv8l" : "Win32",
    });
    await send("Emulation.setTouchEmulationEnabled", {
      enabled: mobileEmulation,
      maxTouchPoints: mobileEmulation ? 5 : 1,
    });
    await send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: 1,
      mobile: width < 600,
    });

    await navigate(cdp, previewUrl);
    await waitFor(cdp, `document.querySelector(".bank-actions")`, "bank actions");
    await wait(500);
    const bankMetrics = await evaluate(`(() => {
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
          right: Math.round(box.right),
          bottom: Math.round(box.bottom),
        };
      };
      const actions = Array.from(document.querySelectorAll(".bank-actions > .btn"));
      const visible = actions.filter((button) => getComputedStyle(button).display !== "none");
      const overlaps = [];
      for (let i = 0; i < visible.length; i += 1) {
        for (let j = i + 1; j < visible.length; j += 1) {
          const a = visible[i].getBoundingClientRect();
          const b = visible[j].getBoundingClientRect();
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            overlaps.push([visible[i].textContent.trim(), visible[j].textContent.trim()]);
          }
        }
      }
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        installButtonVisible: false,
        difficultyPresetsDisplay: getComputedStyle(document.querySelector(".difficulty-presets")).display,
        difficultySliderDisplay: getComputedStyle(document.querySelector(".difficulty-slider-control")).display,
        firstDifficultyButton: document.querySelector(".difficulty-preset")?.textContent.trim(),
        sidebarSource: (() => {
          const source = document.querySelector(".side-filter-panel .tree-child") || document.querySelector(".bank-side .tree-child");
          if (!source) return null;
          const style = getComputedStyle(source);
          return { text: source.textContent.replace(/\\s+/g, " ").trim(), fontSize: style.fontSize, color: style.color, minHeight: style.minHeight };
        })(),
        decorativeLayers: [
          ".p-aurora-spin", ".p-motes", ".p-cursor-glow", ".p-bg-grid",
        ].map((selector) => ({ selector, display: getComputedStyle(document.querySelector(selector)).display })),
        actionButtons: visible.map((button) => ({
          text: button.textContent.replace(/\\s+/g, " ").trim(),
          ...rect(button),
        })),
        overlaps,
      };
    })()`);
    await screenshot(cdp, join(artifactDir, `bank-${width}.png`));

    await navigate(cdp, new URL("/home", previewUrl).href);
    await waitFor(cdp, `document.querySelector(".wb-hero")`, "workbench hero");
    await wait(500);
    const homeMetrics = await evaluate(`(() => {
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
          right: Math.round(box.right),
          bottom: Math.round(box.bottom),
        };
      };
      const topButtons = Array.from(document.querySelectorAll(".wb-hero-compact-actions .wb-hero-action, .wb-hero-meta .wb-hero-action"));
      const overlaps = [];
      for (let i = 0; i < topButtons.length; i += 1) {
        for (let j = i + 1; j < topButtons.length; j += 1) {
          const a = topButtons[i].getBoundingClientRect();
          const b = topButtons[j].getBoundingClientRect();
          const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
          const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          if (overlapX > 1 && overlapY > 1) {
            overlaps.push([topButtons[i].textContent.trim(), topButtons[j].textContent.trim()]);
          }
        }
      }
      return {
        viewportWidth: window.innerWidth,
        documentWidth: document.documentElement.scrollWidth,
        bodyWidth: document.body.scrollWidth,
        buttons: topButtons.map((button) => ({
          text: button.textContent.replace(/\\s+/g, " ").trim(),
          ...rect(button),
        })),
        installButton: (() => {
          const button = document.querySelector(".install-app-button");
          if (!button) return null;
          const style = getComputedStyle(button);
          return { text: button.textContent.trim(), display: style.display, ...rect(button) };
        })(),
        tiles: Array.from(document.querySelectorAll(".wb-tile")).map((button) => ({
          text: button.querySelector("strong")?.textContent.trim(),
          ...rect(button),
        })),
        overlaps,
      };
    })()`);
    await screenshot(cdp, join(artifactDir, `home-${width}.png`));
    report.push({ width, bank: bankMetrics, home: homeMetrics });
  }

  await send("Emulation.setDeviceMetricsOverride", {
    width: 375,
    height: 900,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
    platform: "Linux armv8l",
  });
  await navigate(cdp, new URL("/home", previewUrl).href);
  await waitFor(cdp, `document.querySelector(".install-app-button")`, "Android install button");
  const androidPrompt = await evaluate(`(async () => {
    window.__installPromptCalls = 0;
    const event = new Event("beforeinstallprompt", { cancelable: true });
    event.prompt = async () => { window.__installPromptCalls += 1; };
    event.userChoice = Promise.resolve({ outcome: "dismissed" });
    window.dispatchEvent(event);
    await new Promise((done) => setTimeout(done, 80));
    document.querySelector(".install-app-button").click();
    await new Promise((done) => setTimeout(done, 80));
    return { promptCalls: window.__installPromptCalls, guideVisible: Boolean(document.querySelector(".install-guide")) };
  })()`);

  const noPromptScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const originalAdd = window.addEventListener.bind(window);
      window.addEventListener = (type, listener, options) => {
        if (type === "beforeinstallprompt") return;
        return originalAdd(type, listener, options);
      };
    })();`,
  });
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
    platform: "iPhone",
  });
  await navigate(cdp, new URL("/home", previewUrl).href);
  await waitFor(cdp, `document.querySelector(".install-app-button")`, "iOS install button");
  const iosBeforeClick = await evaluate(`(() => ({
    userAgent: navigator.userAgent,
    standalone: window.navigator.standalone,
    deferred: Boolean(window.__gaoshuDeferredInstallPrompt),
  }))()`);
  await evaluate(`document.querySelector(".install-app-button").click()`);
  await wait(500);
  const iosGuide = await evaluate(`(() => ({
    guide: document.querySelector(".install-guide")?.textContent.replace(/\\s+/g, " ").trim() || null,
    buttonVisible: Boolean(document.querySelector(".install-app-button")),
    modalTitle: document.querySelector(".modal h2, .modal h3, [role=dialog] h2, [role=dialog] h3")?.textContent.trim() || null,
    beforeClick: ${JSON.stringify(iosBeforeClick)},
  }))()`);
  const installGuideShot = await send("Page.captureScreenshot", { format: "png", fromSurface: true });
  writeFileSync(join(artifactDir, "install-ios-guide-375.png"), Buffer.from(installGuideShot.data, "base64"));
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: noPromptScript.identifier });

  const standaloneScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator, "standalone", { configurable: true, value: true });`,
  });
  await navigate(cdp, new URL("/home", previewUrl).href);
  await wait(250);
  const standaloneButtonVisible = await evaluate(`Boolean(document.querySelector(".install-app-button"))`);
  await send("Page.removeScriptToEvaluateOnNewDocument", { identifier: standaloneScript.identifier });

  const output = {
    screens: report,
    install: {
      android: androidPrompt,
      ios: iosGuide,
      standaloneButtonVisible,
    },
  };
  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(output, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(output, null, 2));
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir())) &&
    resolvedProfile.includes("gaoshu-mobile-fix-")
  ) {
    rmSync(resolvedProfile, { recursive: true, force: true });
  }
}
