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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round4-qa";
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4184);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const viewports = [
  { width: 360, height: 800 },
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

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((done) => setTimeout(done, ms));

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
    const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then(
      (response) => response.json(),
    );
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

async function setViewport(cdp, { width, height }) {
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
      + "(KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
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

async function navigate(cdp, route) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(850);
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
    .filter((element) => {
      const position = getComputedStyle(element).position;
      return position === "fixed" || position === "sticky";
    })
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
      const area = overlapArea(
        first.getBoundingClientRect(),
        second.getBoundingClientRect(),
      );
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

  const heroCards = [...document.querySelectorAll(
    ".practice-page .hero-band, .profile-page .hero-band, .bank-page .hero-band",
  )]
    .filter(visible)
    .map((element) => {
      const rect = element.getBoundingClientRect();
      const childBoxes = [...element.children]
        .filter(visible)
        .map((child) => child.getBoundingClientRect());
      const contentBottom = childBoxes.length
        ? Math.max(...childBoxes.map((child) => child.bottom))
        : rect.top;
      const lastChild = [...element.children].filter(visible).at(-1);
      const lastStyle = lastChild ? getComputedStyle(lastChild) : null;
      return {
        selector: label(element),
        height: +rect.height.toFixed(2),
        trailingGap: +Math.max(0, rect.bottom - contentBottom).toFixed(2),
        minHeight: getComputedStyle(element).minHeight,
        cssHeight: getComputedStyle(element).height,
        paddingBottom: getComputedStyle(element).paddingBottom,
        lastChild: lastChild ? label(lastChild) : null,
        lastChildBottom: lastChild ? +lastChild.getBoundingClientRect().bottom.toFixed(2) : null,
        lastChildMarginBottom: lastStyle?.marginBottom || null,
      };
    });

  return {
    route: location.pathname,
    viewport: { width: innerWidth, height: innerHeight },
    documentWidth: document.documentElement.scrollWidth,
    header: headerBox,
    pagePaddingTop,
    firstContent: firstContentBox,
    contentClearance: headerBox && firstContentBox
      ? +(firstContentBox.top - headerBox.bottom).toFixed(2)
      : null,
    fixedAndSticky,
    fixedOverlaps,
    controlOverlaps,
    heroCards,
    install: {
      globalBanner: Boolean(document.querySelector(".global-install-banner")),
      homeInstallButton: Boolean(document.querySelector(".install-app-button")),
      manualEntry: Boolean(document.querySelector("[data-install-entry=manual]")),
    },
  };
})()`;

async function setUser(cdp, role) {
  const user = {
    student: { user_id: "round4-qa-student", nickname: "测试学生", role: "student", token: "round4-student-token" },
    teacher: { user_id: "round4-qa-teacher", nickname: "测试教师", role: "teacher", token: "round4-teacher-token" },
    admin: { user_id: "round4-qa-admin", nickname: "测试管理员", role: "admin", token: "round4-admin-token" },
  }[role];
  await cdp.evaluate(`localStorage.setItem("gs_user", ${JSON.stringify(JSON.stringify(user))})`);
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

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round4-"));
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
const report = { generatedAt: new Date().toISOString(), pages: [], install: {} };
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
        localStorage.removeItem("gs_install_prompt_dismissed");
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  for (const viewport of viewports) {
    await setViewport(cdp, viewport);
    for (const pageCase of pageCases) {
      await setUser(cdp, pageCase.role);
      await navigate(cdp, pageCase.route);
      await waitFor(cdp, `document.querySelector("main.page")`, `${pageCase.route} page`);
      await waitFor(cdp, `document.documentElement.classList.contains("gs-mobile-fixed-header")`, "measured mobile header");

      const screenshot = `${pageCase.slug}-${viewport.width}x${viewport.height}.png`;
      await captureViewport(cdp, screenshot);
      const metrics = await evaluate(measurePageExpression);

      await evaluate(`window.scrollTo(0, Math.min(640, document.documentElement.scrollHeight - innerHeight))`);
      await delay(120);
      const scrolled = await evaluate(measurePageExpression);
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

  await setViewport(cdp, viewports[1]);
  await setUser(cdp, "student");
  await navigate(cdp, "/home");
  const homeInstall = await evaluate(`(() => ({
    globalBanner: Boolean(document.querySelector(".global-install-banner")),
    installEntry: Boolean(document.querySelector(".install-app-button, [data-install-entry=manual]")),
  }))()`);

  await navigate(cdp, "/me");
  await waitFor(cdp, `document.querySelector("[data-install-entry=manual]")`, "manual install entry");
  await evaluate(`document.querySelector("[data-install-entry=manual]").click()`);
  await waitFor(cdp, `document.querySelector(".install-guide-modal")`, "install guide modal");
  await captureViewport(cdp, "install-guide-390x844.png");
  const opened = await evaluate(`(() => ({
    modal: Boolean(document.querySelector(".install-guide-modal")),
    closeLabel: document.querySelector(".install-guide-modal .modal-close")?.getAttribute("aria-label") || null,
  }))()`);
  await evaluate(`document.querySelector(".install-guide-modal .modal-close").click()`);
  await waitFor(cdp, `!document.querySelector(".install-guide-modal")`, "install guide closed");
  const dismissed = await evaluate(`(() => ({
    modal: Boolean(document.querySelector(".install-guide-modal")),
    stored: localStorage.getItem("gs_install_prompt_dismissed"),
  }))()`);

  await cdp.send("Page.reload", { ignoreCache: false });
  await waitFor(cdp, `document.querySelector("main.page")`, "profile after reload");
  await delay(500);
  const afterReload = await evaluate(`(() => ({
    modal: Boolean(document.querySelector(".install-guide-modal")),
    globalBanner: Boolean(document.querySelector(".global-install-banner")),
    homeInstallButton: Boolean(document.querySelector(".install-app-button")),
    entry: Boolean(document.querySelector("[data-install-entry=manual]")),
  }))()`);
  await evaluate(`document.querySelector("[data-install-entry=manual]").click()`);
  await waitFor(cdp, `document.querySelector(".install-guide-modal")`, "install guide reopened");
  const reopened = await evaluate(`Boolean(document.querySelector(".install-guide-modal"))`);

  await navigate(cdp, "/settings");
  const settingsEntry = await evaluate(`Boolean(document.querySelector("[data-install-entry=manual]"))`);
  report.install = {
    home: homeInstall,
    opened,
    dismissed,
    afterReload,
    reopened,
    settingsEntry,
    screenshots: {
      guide: "install-guide-390x844.png",
    },
  };

  report.summary = {
    pageChecks: report.pages.length,
    fixedOverlaps: report.pages.filter((page) => page.metrics.fixedOverlaps.length > 0).length,
    scrollOverlaps: report.pages.filter((page) => page.scrolledFixedOverlaps.length > 0).length,
    contentClearanceFailures: report.pages.filter((page) => (
      page.metrics.contentClearance === null || page.metrics.contentClearance < -0.5
    )).length,
    paddingMismatches: report.pages.filter((page) => (
      page.metrics.header && page.metrics.pagePaddingTop !== page.metrics.header.height
    )).length,
    cardBlankFailures: report.pages.filter((page) => (
      page.metrics.heroCards.some((card) => card.trailingGap > 16)
    )).length,
    controlOverlapFailures: report.pages.filter((page) => (
      page.metrics.controlOverlaps.length > 0
    )).length,
  };

  writeFileSync(
    join(artifactDir, "report.json"),
    `${JSON.stringify(report, null, 2)}\n`,
    "utf8",
  );
  console.log(JSON.stringify(report.summary, null, 2));
  if (Object.entries(report.summary)
    .filter(([key]) => key !== "pageChecks")
    .some(([, value]) => value !== 0)) {
    process.exitCode = 2;
  }
} finally {
  cdp?.socket.close();
  stopProcess(chrome);
  stopProcess(preview);
  const resolvedProfile = resolve(profileDir);
  if (
    resolvedProfile.startsWith(resolve(tmpdir()))
    && resolvedProfile.includes("gaoshu-mobile-round4-")
  ) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
    } catch {
      // Chrome can keep a Crashpad handle open briefly.
    }
  }
  setTimeout(() => process.exit(process.exitCode || 0), 0);
}
