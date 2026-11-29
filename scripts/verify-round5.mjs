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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round5-qa";
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4185);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const defaultUa = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36";
const appUa = `${defaultUa} GaoshuTikuApp/2.0`;
const viewports = [
  { width: 360, height: 800 },
  { width: 375, height: 812 },
  { width: 390, height: 844 },
];
const pageCases = [
  { slug: "home", route: "/home", role: "student" },
  { slug: "bank", route: "/bank", role: "student" },
  { slug: "practice", route: "/practice/start", role: "student" },
  { slug: "profile", route: "/me", role: "student" },
  { slug: "teacher", route: "/teacher", role: "teacher" },
  { slug: "admin", route: "/admin/import", role: "admin" },
  { slug: "wrongbook", route: "/books/wrong", role: "student" },
  { slug: "settings", route: "/settings", role: "student" },
];
const installSweepCases = [
  ...pageCases,
  { slug: "guide", route: "/guide", role: "student" },
];

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

async function waitForHttp(url, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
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

async function setViewport(cdp, { width, height }, userAgent = defaultUa) {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent,
    platform: "Linux armv8l",
  });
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

async function setDisplayMode(cdp, mode = null) {
  await cdp.send("Emulation.setEmulatedMedia", {
    media: "screen",
    features: mode ? [{ name: "display-mode", value: mode }] : [],
  });
}

async function injectDisplayMode(cdp, mode) {
  return cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const originalMatchMedia = window.matchMedia.bind(window);
      window.matchMedia = (query) => {
        const match = String(query).match(/display-mode:\\s*([a-z-]+)/i);
        if (!match) return originalMatchMedia(query);
        const matches = match[1].toLowerCase() === ${JSON.stringify(mode)};
        return {
          matches,
          media: query,
          onchange: null,
          addEventListener() {},
          removeEventListener() {},
          addListener() {},
          removeListener() {},
          dispatchEvent() { return true; },
        };
      };
    })();`,
  });
}

async function navigate(cdp, route) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(700);
}

async function waitFor(cdp, expression, label, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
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

const measurePageExpression = `(() => {
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none"
      && style.visibility !== "hidden"
      && Number(style.opacity || 1) > 0.01
      && rect.width > 1
      && rect.height > 1;
  };
  const box = (element) => {
    const rect = element.getBoundingClientRect();
    return {
      left: +rect.left.toFixed(2),
      top: +rect.top.toFixed(2),
      right: +rect.right.toFixed(2),
      bottom: +rect.bottom.toFixed(2),
      width: +rect.width.toFixed(2),
      height: +rect.height.toFixed(2),
    };
  };
  const label = (element) => {
    const className = typeof element.className === "string"
      ? element.className
      : element.getAttribute("class") || "";
    return element.id
      ? "#" + element.id
      : element.tagName.toLowerCase() + (className ? "." + className.trim().split(/\\s+/).join(".") : "");
  };
  const overlapArea = (a, b) => {
    const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return width > 0 && height > 0 ? +(width * height).toFixed(2) : 0;
  };

  const fixedAndSticky = [...document.querySelectorAll("body *")]
    .filter((element) => ["fixed", "sticky"].includes(getComputedStyle(element).position))
    .filter(visible)
    .map((element) => ({
      selector: label(element),
      position: getComputedStyle(element).position,
      rect: box(element),
    }));

  const fixedOverlaps = [];
  for (let left = 0; left < fixedAndSticky.length; left += 1) {
    for (let right = left + 1; right < fixedAndSticky.length; right += 1) {
      const area = overlapArea(fixedAndSticky[left].rect, fixedAndSticky[right].rect);
      if (area > 0) {
        fixedOverlaps.push({
          first: fixedAndSticky[left].selector,
          second: fixedAndSticky[right].selector,
          area,
        });
      }
    }
  }

  const controls = [...document.querySelectorAll("button, a, input, select, textarea")]
    .filter(visible)
    .filter((element) => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > 0 && rect.top < innerHeight;
    });
  const controlOverlaps = [];
  for (let left = 0; left < controls.length; left += 1) {
    for (let right = left + 1; right < controls.length; right += 1) {
      const first = controls[left];
      const second = controls[right];
      if (first.contains(second) || second.contains(first)) continue;
      if (
        first.closest(".mobile-dock, .masthead")
        || second.closest(".mobile-dock, .masthead")
      ) continue;
      const area = overlapArea(first.getBoundingClientRect(), second.getBoundingClientRect());
      if (area > 2) {
        controlOverlaps.push({
          first: label(first),
          firstText: first.textContent.replace(/\\s+/g, " ").trim().slice(0, 36),
          second: label(second),
          secondText: second.textContent.replace(/\\s+/g, " ").trim().slice(0, 36),
          area,
        });
      }
    }
  }

  const header = document.querySelector("[data-page-chrome=top]");
  const page = document.querySelector("main.page");
  const firstContent = page?.querySelector(":scope > *");
  const headerBox = header ? box(header) : null;
  const firstContentBox = firstContent ? box(firstContent) : null;
  const pagePaddingTop = page
    ? +parseFloat(getComputedStyle(page).paddingTop).toFixed(2)
    : null;
  const settings = document.querySelector(".header-settings-link");
  const auth = document.querySelector(".masthead-actions .auth-action");
  const sound = document.querySelector(".masthead-actions .sound-toggle");
  const settingsBox = settings ? box(settings) : null;
  const authBox = auth ? box(auth) : null;
  const soundBox = sound ? box(sound) : null;
  const sameRow = settingsBox && authBox && soundBox
    ? Math.abs((settingsBox.top + settingsBox.height / 2) - (authBox.top + authBox.height / 2)) <= 1
      && Math.abs((settingsBox.top + settingsBox.height / 2) - (soundBox.top + soundBox.height / 2)) <= 1
    : false;
  const headerGaps = settingsBox && authBox && soundBox
    ? {
        authToSettings: +(settingsBox.left - authBox.right).toFixed(2),
        settingsToSound: +(soundBox.left - settingsBox.right).toFixed(2),
      }
    : null;

  const cardSelectors = ".hero-band, .practice-card, .wb-app-hero";
  const cards = [...document.querySelectorAll(cardSelectors)]
    .filter(visible)
    .map((element) => {
      const rect = element.getBoundingClientRect();
      const childBoxes = [...element.children]
        .filter(visible)
        .map((child) => child.getBoundingClientRect());
      const contentBottom = childBoxes.length
        ? Math.max(...childBoxes.map((child) => child.bottom))
        : rect.top;
      return {
        selector: label(element),
        height: +rect.height.toFixed(2),
        trailingGap: +Math.max(0, rect.bottom - contentBottom).toFixed(2),
        minHeight: getComputedStyle(element).minHeight,
        cssHeight: getComputedStyle(element).height,
      };
    });

  const installSelectors = [
    ".install-entry",
    ".install-app-button",
    "[data-install-entry=manual]",
    ".install-guide-modal",
    ".guide-install-panel",
  ].join(",");

  return {
    route: location.pathname,
    viewport: { width: innerWidth, height: innerHeight },
    documentWidth: document.documentElement.scrollWidth,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    header: headerBox,
    pagePaddingTop,
    firstContent: firstContentBox,
    contentClearance: headerBox && firstContentBox
      ? +(firstContentBox.top - headerBox.bottom).toFixed(2)
      : null,
    fixedAndSticky,
    fixedOverlaps,
    controlOverlaps,
    cards,
    headerSettings: {
      present: Boolean(settings),
      sameRow,
      settings: settingsBox,
      auth: authBox,
      sound: soundBox,
      gaps: headerGaps,
    },
    install: {
      anyNode: document.querySelectorAll(installSelectors).length,
      globalBanner: Boolean(document.querySelector(".global-install-banner")),
      homeInstallButton: Boolean(document.querySelector(".install-app-button")),
      manualEntry: Boolean(document.querySelector("[data-install-entry=manual]")),
      guidePanel: Boolean(document.querySelector(".guide-install-panel")),
    },
  };
})()`;

async function setUser(cdp, role) {
  const user = {
    student: {
      user_id: "round5-qa-student",
      nickname: "测试学生",
      role: "student",
      token: "round5-student-token",
    },
    teacher: {
      user_id: "round5-qa-teacher",
      nickname: "测试教师",
      role: "teacher",
      token: "round5-teacher-token",
    },
    admin: {
      user_id: "round5-qa-admin",
      nickname: "测试管理员",
      role: "admin",
      token: "round5-admin-token",
    },
  }[role];
  await cdp.evaluate(`localStorage.setItem("gs_user", ${JSON.stringify(JSON.stringify(user))})`);
}

async function measureCurrent(cdp) {
  return cdp.evaluate(measurePageExpression);
}

async function runAudioCoverage(cdp, route, role) {
  await setUser(cdp, role);
  await navigate(cdp, route);
  await waitFor(cdp, `document.querySelector("main.page")`, `${route} audio page`);
  return cdp.evaluate(`(async () => {
    const visible = (element) => {
      const style = getComputedStyle(element);
      const rect = element.getBoundingClientRect();
      return style.display !== "none"
        && style.visibility !== "hidden"
        && Number(style.opacity || 1) > 0.01
        && rect.width > 1
        && rect.height > 1;
    };
    const selector = [
      "button",
      "a[href]",
      "input:not([type=hidden])",
      "select",
      "textarea",
      "summary",
      "[role=button]",
      "[role=menuitem]",
      "[role=tab]",
      "[role=switch]",
      "[role=checkbox]",
      "[data-sound]",
      ".qcard",
      ".book-entry",
      ".wb-action-card",
      ".settings-hub-card"
    ].join(",");
    const nodes = [];
    const seen = new Set();
    for (const node of document.querySelectorAll(selector)) {
      if (seen.has(node) || !visible(node)) continue;
      if (node.disabled || node.getAttribute("aria-disabled") === "true") continue;
      seen.add(node);
      node.dataset.qaAudioId = "audio-" + nodes.length;
      nodes.push(node);
    }
    const beforeCount = window.__gsSound?.count || 0;
    const beforeLog = (window.__gsSoundClicks || []).length;
    const suppress = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener("click", suppress, true);
    for (const node of nodes) {
      node.dispatchEvent(new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        view: window,
      }));
      await new Promise((done) => setTimeout(done, 90));
    }
    document.removeEventListener("click", suppress, true);
    const logs = (window.__gsSoundClicks || []).slice(beforeLog);
    const byId = new Map(logs.map((entry) => [entry.qaTargetId, entry]));
    const records = nodes.map((node) => {
      const entry = byId.get(node.dataset.qaAudioId);
      return {
        id: node.dataset.qaAudioId,
        tag: node.tagName.toLowerCase(),
        className: typeof node.className === "string" ? node.className.slice(0, 100) : "",
        text: node.textContent.replace(/\\s+/g, " ").trim().slice(0, 60),
        type: entry?.type || null,
        played: Boolean(entry?.played),
      };
    });
    return {
      route: location.pathname,
      total: nodes.length,
      played: records.filter((record) => record.played).length,
      missing: records.filter((record) => !record.played),
      records,
      byType: records.reduce((counts, record) => {
        if (record.type) counts[record.type] = (counts[record.type] || 0) + 1;
        return counts;
      }, {}),
      countDelta: (window.__gsSound?.count || 0) - beforeCount,
      soundOn: Boolean(window.__gsSound?.on),
    };
  })()`);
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

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round5-"));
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
  pages: [],
  install: {},
  audio: { routes: [], mute: {}, modal: {} },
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

  for (const viewport of viewports) {
    await setDisplayMode(cdp);
    await setViewport(cdp, viewport);
    for (const pageCase of pageCases) {
      await setUser(cdp, pageCase.role);
      await navigate(cdp, pageCase.route);
      await waitFor(cdp, `document.querySelector("main.page")`, `${pageCase.route} page`);
      await waitFor(
        cdp,
        `document.documentElement.classList.contains("gs-mobile-fixed-header")`,
        "measured mobile header",
      );

      let screenshot = null;
      if (viewport.width !== 375) {
        screenshot = `${pageCase.slug}-${viewport.width}x${viewport.height}.png`;
        await captureViewport(cdp, screenshot);
      }
      const metrics = await measureCurrent(cdp);
      await evaluate(`window.scrollTo(0, Math.min(640, document.documentElement.scrollHeight - innerHeight))`);
      await delay(120);
      const scrolled = await measureCurrent(cdp);
      await evaluate("window.scrollTo(0, 0)");

      report.pages.push({
        ...pageCase,
        viewport,
        screenshot,
        metrics,
        scrolledFixedOverlaps: scrolled.fixedOverlaps,
      });
    }
  }

  await setViewport(cdp, viewports[2]);

  for (const pageCase of pageCases) {
    const coverage = await runAudioCoverage(cdp, pageCase.route, pageCase.role);
    report.audio.routes.push({
      slug: pageCase.slug,
      requestedRoute: pageCase.route,
      ...coverage,
    });
  }

  await setUser(cdp, "student");
  await navigate(cdp, "/home");
  await evaluate(`document.querySelector(".sound-toggle").click()`);
  await waitFor(cdp, `window.__gsSound?.on === false`, "sound disabled");
  report.audio.mute = await evaluate(`(async () => {
    const before = window.__gsSound?.count || 0;
    const logBefore = (window.__gsSoundClicks || []).length;
    const targets = [
      document.querySelector(".header-settings-link"),
      document.querySelector(".mobile-dock-link"),
      document.querySelector(".wb-action-card"),
      document.querySelector(".wb-tool-grid button"),
    ].filter(Boolean);
    const suppress = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    document.addEventListener("click", suppress, true);
    for (const node of targets) {
      node?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
      await new Promise((done) => setTimeout(done, 90));
    }
    document.removeEventListener("click", suppress, true);
    return {
      soundOn: Boolean(window.__gsSound?.on),
      before,
      after: window.__gsSound?.count || 0,
      attempts: targets.length,
      loggedAttempts: (window.__gsSoundClicks || []).length - logBefore,
      playedAttempts: (window.__gsSoundClicks || []).slice(logBefore).filter((entry) => entry.played).length,
      stored: localStorage.getItem("gs_sound"),
    };
  })()`);
  await evaluate(`document.querySelector(".sound-toggle").click()`);
  await waitFor(cdp, `window.__gsSound?.on === true`, "sound enabled");

  await navigate(cdp, "/settings");
  await waitFor(cdp, `document.querySelector(".settings-hub-card")`, "settings cards");
  const modalBefore = await evaluate(`(window.__gsSoundClicks || []).length`);
  await evaluate(`document.querySelector(".settings-hub-card").click()`);
  await waitFor(cdp, `document.querySelector(".modal")`, "settings modal");
  const modalOpenLog = await evaluate(`(window.__gsSoundClicks || []).slice(${modalBefore}).at(-1)`);
  await evaluate(`document.querySelector(".modal-close").click()`);
  await waitFor(cdp, `!document.querySelector(".modal")`, "settings modal closed");
  const modalCloseLog = await evaluate(`(window.__gsSoundClicks || []).at(-1)`);
  report.audio.modal = { before: modalBefore, open: modalOpenLog, close: modalCloseLog };

  const setNormal = async () => {
    await setDisplayMode(cdp);
    await setViewport(cdp, viewports[2], defaultUa);
    await evaluate(`localStorage.removeItem("gs_install_prompt_dismissed")`);
  };
  const installState = async () => evaluate(`(() => ({
    anyNode: document.querySelectorAll([
      ".install-entry",
      ".install-app-button",
      "[data-install-entry=manual]",
      ".install-guide-modal",
      ".guide-install-panel"
    ].join(",")).length,
    manualEntry: Boolean(document.querySelector("[data-install-entry=manual]")),
    guideModal: Boolean(document.querySelector(".install-guide-modal")),
    guidePanel: Boolean(document.querySelector(".guide-install-panel")),
    ua: navigator.userAgent,
  }))()`);

  await setNormal();
  await setUser(cdp, "student");
  await navigate(cdp, "/home");
  const normalHome = await installState();
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("main.page")`, "normal profile");
  await waitFor(cdp, `document.querySelector("[data-install-entry=manual]")`, "normal manual entry");
  const normalProfile = await installState();
  await captureViewport(cdp, "install-normal-browser-390x844.png");

  const envResults = {
    normal: { home: normalHome, profile: normalProfile },
    standalone: {},
    appUa: {},
    fullscreen: {},
    minimalUi: {},
    iosStandalone: {},
    dismissed: {},
  };

  await setDisplayMode(cdp);
  await setViewport(cdp, viewports[2], defaultUa);
  const standaloneScript = await injectDisplayMode(cdp, "standalone");
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("main.page")`, "standalone profile");
  envResults.standalone.profile = await installState();
  await captureViewport(cdp, "install-standalone-390x844.png");
  await send("Page.removeScriptToEvaluateOnNewDocument", {
    identifier: standaloneScript.identifier,
  });

  await setDisplayMode(cdp);
  await setViewport(cdp, viewports[2], appUa);
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("main.page")`, "app UA profile");
  envResults.appUa.profile = await installState();
  await captureViewport(cdp, "install-app-ua-390x844.png");

  for (const mode of ["fullscreen", "minimal-ui"]) {
    await setDisplayMode(cdp);
    await setViewport(cdp, viewports[2], defaultUa);
    const modeScript = await injectDisplayMode(cdp, mode);
    await navigate(cdp, "/me");
    await waitFor(cdp, `document.querySelector("main.page")`, `${mode} profile`);
    (mode === "fullscreen" ? envResults.fullscreen : envResults.minimalUi).profile = await installState();
    await send("Page.removeScriptToEvaluateOnNewDocument", {
      identifier: modeScript.identifier,
    });
  }

  await setDisplayMode(cdp);
  await setViewport(cdp, viewports[2], defaultUa);
  const iosStandaloneScript = await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `Object.defineProperty(navigator, "standalone", { configurable: true, value: true });`,
  });
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("main.page")`, "iOS standalone profile");
  envResults.iosStandalone.profile = await installState();
  await send("Page.removeScriptToEvaluateOnNewDocument", {
    identifier: iosStandaloneScript.identifier,
  });

  await setDisplayMode(cdp);
  await setViewport(cdp, viewports[2], defaultUa);
  await evaluate(`localStorage.setItem("gs_install_prompt_dismissed", "1")`);
  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("main.page")`, "dismissed profile");
  envResults.dismissed.profile = await installState();

  const sweep = [];
  for (const environment of ["standalone", "appUa"]) {
    for (const pageCase of installSweepCases) {
      await setNormal();
      let modeScript = null;
      if (environment === "standalone") {
        await setDisplayMode(cdp);
        await setViewport(cdp, viewports[2], defaultUa);
        modeScript = await injectDisplayMode(cdp, "standalone");
      } else {
        await setDisplayMode(cdp);
        await setViewport(cdp, viewports[2], appUa);
      }
      await setUser(cdp, pageCase.role);
      await navigate(cdp, pageCase.route);
      await waitFor(cdp, `document.querySelector("main.page")`, `${environment} ${pageCase.route}`);
      sweep.push({
        environment,
        route: pageCase.route,
        ...(await installState()),
      });
      if (modeScript) {
        await send("Page.removeScriptToEvaluateOnNewDocument", {
          identifier: modeScript.identifier,
        });
      }
    }
  }

  await setNormal();
  await navigate(cdp, "/guide");
  await waitFor(cdp, `document.querySelector("main.page")`, "guide without install panel");
  envResults.normalGuide = await installState();

  report.install = { environments: envResults, sweep };
  report.summary = {
    pageChecks: report.pages.length,
    horizontalOverflowFailures: report.pages.filter(
      (page) => page.metrics.horizontalOverflow,
    ).length,
    fixedOverlapPairs: report.pages.reduce(
      (sum, page) => sum + page.metrics.fixedOverlaps.length,
      0,
    ),
    scrolledFixedOverlapPairs: report.pages.reduce(
      (sum, page) => sum + page.scrolledFixedOverlaps.length,
      0,
    ),
    settingsEntryFailures: report.pages
      .filter((page) => !page.metrics.headerSettings.present || !page.metrics.headerSettings.sameRow)
      .length,
    contentClearanceFailures: report.pages.filter(
      (page) => page.metrics.contentClearance === null || page.metrics.contentClearance < -0.5,
    ).length,
    paddingMismatches: report.pages.filter(
      (page) => page.metrics.header
        && page.metrics.pagePaddingTop !== page.metrics.header.height,
    ).length,
    cardBlankFailures: report.pages.filter(
      (page) => page.metrics.cards.some((card) => card.trailingGap > 30),
    ).length,
    controlOverlapFailures: report.pages.filter(
      (page) => page.metrics.controlOverlaps.length > 0,
    ).length,
    audioInteractiveCount: report.audio.routes.reduce(
      (sum, route) => sum + route.total,
      0,
    ),
    audioMissingCount: report.audio.routes.reduce(
      (sum, route) => sum + route.missing.length,
      0,
    ),
    muteLeakCount: report.audio.mute.after - report.audio.mute.before,
    installSuppressionFailures: [
      envResults.standalone.profile,
      envResults.appUa.profile,
      envResults.fullscreen.profile,
      envResults.minimalUi.profile,
      envResults.iosStandalone.profile,
      envResults.dismissed.profile,
      ...sweep,
    ].filter((entry) => entry?.anyNode !== 0).length,
    normalManualEntryMissing: normalProfile.manualEntry ? 0 : 1,
    guideDefaultInstallPanelVisible: envResults.normalGuide.guidePanel ? 1 : 0,
  };

  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report.summary, null, 2));

  const hardFailures = [
    "horizontalOverflowFailures",
    "fixedOverlapPairs",
    "scrolledFixedOverlapPairs",
    "settingsEntryFailures",
    "contentClearanceFailures",
    "paddingMismatches",
    "cardBlankFailures",
    "controlOverlapFailures",
    "audioMissingCount",
    "muteLeakCount",
    "installSuppressionFailures",
    "normalManualEntryMissing",
    "guideDefaultInstallPanelVisible",
  ];
  if (hardFailures.some((key) => report.summary[key] !== 0)) {
    process.exitCode = 2;
  }
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-mobile-round5-")
  ) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
    } catch {
      // Chrome can keep a Crashpad handle open briefly.
    }
  }
  setTimeout(() => process.exit(process.exitCode || 0), 0);
}
