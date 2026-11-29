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
const artifactDir = process.env.QA_DIR || "D:/_scratch/mobile-round6-qa";
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const previewPort = Number(process.env.PREVIEW_PORT || 4186);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const viewport = { width: 390, height: 844 };
const student = {
  user_id: "round6-qa-student",
  nickname: "测试学生",
  role: "student",
  token: "round6-student-token",
};
const routeCases = [
  { slug: "home", route: "/home", user: student, screenshot: false },
  { slug: "bank", route: "/bank", user: student, screenshot: true },
  { slug: "practice", route: "/practice/start", user: student, screenshot: true },
  { slug: "profile", route: "/me", user: student, screenshot: true },
  { slug: "wrongbook", route: "/books/wrong", user: student, screenshot: false },
  { slug: "settings", route: "/settings", user: student, screenshot: false },
  { slug: "guide", route: "/guide", user: student, screenshot: false },
  { slug: "login", route: "/login", user: null, screenshot: false },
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

async function navigate(cdp, route) {
  const loaded = cdp.waitForEvent("Page.loadEventFired");
  const url = new URL(route, previewUrl);
  url.searchParams.set("qa", String(Date.now()));
  await cdp.send("Page.navigate", { url: url.href });
  await loaded;
  await delay(900);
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

async function captureClip(cdp, clip, filename) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: true,
    clip: {
      x: Math.max(0, clip.x),
      y: Math.max(0, clip.y),
      width: clip.width,
      height: clip.height,
      scale: 1,
    },
  });
  writeFileSync(join(artifactDir, filename), Buffer.from(shot.data, "base64"));
}

const measureExpression = `(() => {
  const round = (value) => +Number(value).toFixed(2);
  const visible = (element) => {
    if (!element) return false;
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
      left: round(rect.left),
      top: round(rect.top),
      right: round(rect.right),
      bottom: round(rect.bottom),
      width: round(rect.width),
      height: round(rect.height),
    };
  };
  const className = (element) => (
    typeof element.className === "string"
      ? element.className
      : element.getAttribute("class") || ""
  );
  const label = (element) => (
    element.id
      ? "#" + element.id
      : element.tagName.toLowerCase()
        + (className(element) ? "." + className(element).trim().split(/\\s+/).join(".") : "")
  );
  const text = (element) => (element.textContent || "").replace(/\\s+/g, " ").trim();
  const textBox = (element) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let node;
    const rects = [];
    while ((node = walker.nextNode())) {
      if (!node.nodeValue || !node.nodeValue.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (rect.width > 0 && rect.height > 0) rects.push(rect);
      }
    }
    if (!rects.length) return null;
    return {
      left: round(Math.min(...rects.map((rect) => rect.left))),
      top: round(Math.min(...rects.map((rect) => rect.top))),
      right: round(Math.max(...rects.map((rect) => rect.right))),
      bottom: round(Math.max(...rects.map((rect) => rect.bottom))),
    };
  };
  const actionSelector = [
    ".btn",
    ".selection-clear",
    ".wb-utility-row > button",
    ".header-role-switch a",
    ".header-settings-link"
  ].join(",");
  const actionButtons = [...document.querySelectorAll(actionSelector)]
    .filter((element, index, all) => all.indexOf(element) === index)
    .filter(visible)
    .map((element) => {
      const rect = box(element);
      const innerText = textBox(element);
      return {
        label: label(element),
        name: text(element).slice(0, 60) || element.getAttribute("aria-label") || "",
        rect,
        atLeast44: rect.height >= 44 - 0.01,
        textInsets: innerText ? {
          left: round(innerText.left - rect.left),
          right: round(rect.right - innerText.right),
          top: round(innerText.top - rect.top),
          bottom: round(rect.bottom - innerText.bottom),
        } : null,
      };
    });
  const buttonSizeFailures = actionButtons
    .filter((button) => !button.atLeast44)
    .map((button) => ({ name: button.name, label: button.label, height: button.rect.height }));
  const textInsetFailures = actionButtons
    .filter((button) => button.textInsets)
    .filter((button) => (
      button.textInsets.left < 18 - 0.5
      || button.textInsets.right < 18 - 0.5
      || button.textInsets.top < 12 - 0.5
      || button.textInsets.bottom < 12 - 0.5
    ))
    .map((button) => ({
      name: button.name,
      label: button.label,
      textInsets: button.textInsets,
    }));

  const cardSelector = [
    ".hero-band",
    ".practice-card",
    ".wb-app-hero",
    ".qcard",
    ".bank-toolbar",
    ".bank-selection",
    ".book-entry",
    ".settings-hub-card",
    ".panel",
    ".card"
  ].join(",");
  const cards = [...document.querySelectorAll(cardSelector)]
    .filter((element, index, all) => all.indexOf(element) === index)
    .filter(visible)
    .map((element) => {
      const rect = box(element);
      const first = [...element.children].find((child) => {
        if (!visible(child)) return false;
        const position = getComputedStyle(child).position;
        return position !== "absolute" && position !== "fixed";
      });
      return {
        label: label(element),
        rect,
        firstChild: first ? label(first) : null,
        paddingTop: first ? round(first.getBoundingClientRect().top - rect.top) : null,
      };
    });
  const cardInsetFailures = cards
    .filter((card) => card.paddingTop !== null && card.paddingTop < 16 - 0.5)
    .map((card) => ({
      card: card.label,
      firstChild: card.firstChild,
      paddingTop: card.paddingTop,
    }));

  const gapGroups = [
    ".bank-selection",
    ".bank-selection-actions",
    ".wb-utility-row",
    ".qcard-actions",
    ".verdict",
  ];
  const buttonGapFailures = [];
  const buttonGapSamples = [];
  for (const selector of gapGroups) {
    for (const group of [...document.querySelectorAll(selector)].filter(visible)) {
      const actionNodes = [...group.querySelectorAll(
        ".btn, .selection-clear, button"
      )].filter((element, index, all) => all.indexOf(element) === index).filter(visible);
      for (let firstIndex = 0; firstIndex < actionNodes.length; firstIndex += 1) {
        for (let secondIndex = firstIndex + 1; secondIndex < actionNodes.length; secondIndex += 1) {
          const first = actionNodes[firstIndex].getBoundingClientRect();
          const second = actionNodes[secondIndex].getBoundingClientRect();
          const horizontalOverlap = Math.min(first.right, second.right) - Math.max(first.left, second.left);
          const verticalOverlap = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
          let gap = null;
          if (verticalOverlap > 2 && horizontalOverlap < 0) gap = -horizontalOverlap;
          if (horizontalOverlap > 2 && verticalOverlap < 0) gap = -verticalOverlap;
          if (gap === null || gap > 80) continue;
          const sample = {
            group: label(group),
            first: text(actionNodes[firstIndex]).slice(0, 28),
            second: text(actionNodes[secondIndex]).slice(0, 28),
            gap: round(gap),
          };
          buttonGapSamples.push(sample);
          if (gap < 10 - 0.5) buttonGapFailures.push(sample);
        }
      }
    }
  }

  const cardPairs = [];
  for (const container of [
    ...document.querySelectorAll(".qlist, .book-entry-row")
  ].filter(visible)) {
    const children = [...container.children].filter(visible);
    for (let index = 0; index < children.length - 1; index += 1) {
      const firstCard = children[index].matches(cardSelector)
        ? children[index]
        : children[index].querySelector(cardSelector);
      const secondCard = children[index + 1].matches(cardSelector)
        ? children[index + 1]
        : children[index + 1].querySelector(cardSelector);
      if (!firstCard || !secondCard) continue;
      const first = firstCard.getBoundingClientRect();
      const second = secondCard.getBoundingClientRect();
      const horizontalOverlap = Math.min(first.right, second.right) - Math.max(first.left, second.left);
      const verticalOverlap = Math.min(first.bottom, second.bottom) - Math.max(first.top, second.top);
      const gap = horizontalOverlap > 2
        ? second.top - first.bottom
        : verticalOverlap > 2
          ? second.left - first.right
          : null;
      if (gap !== null) cardPairs.push({
        container: label(container),
        first: label(firstCard),
        second: label(secondCard),
        gap: round(gap),
      });
    }
  }
  const cardGapFailures = cardPairs.filter((pair) => pair.gap < 12 - 0.5);

  const equalWidthGroups = [
    ".header-role-switch",
    ".practice-setup-actions",
    ".bank-selection-actions",
    ".wb-utility-row",
    ".qcard-actions",
    ".verdict",
  ];
  const equalWidthFailures = [];
  for (const selector of equalWidthGroups) {
    for (const group of [...document.querySelectorAll(selector)].filter(visible)) {
      const nodes = [...group.querySelectorAll(".btn, button, .header-role-switch a")]
        .filter((element, index, all) => all.indexOf(element) === index)
        .filter(visible);
      for (let index = 0; index < nodes.length - 1; index += 1) {
        const first = nodes[index].getBoundingClientRect();
        const second = nodes[index + 1].getBoundingClientRect();
        const sameRow = Math.abs((first.top + first.height / 2) - (second.top + second.height / 2)) <= 2;
        if (!sameRow || Math.abs(first.width - second.width) <= 1) continue;
        equalWidthFailures.push({
          group: label(group),
          first: text(nodes[index]).slice(0, 28),
          firstWidth: round(first.width),
          second: text(nodes[index + 1]).slice(0, 28),
          secondWidth: round(second.width),
        });
      }
    }
  }

  const header = document.querySelector(".masthead");
  const page = document.querySelector("main.page");
  const dock = document.querySelector(".mobile-dock");
  const settings = document.querySelector(".header-settings-link");
  const roleSwitch = document.querySelector(".header-role-switch");
  const roleLinks = [...document.querySelectorAll(".header-role-switch a")].filter(visible);
  const brand = document.querySelector(".brand");
  const headerRect = header ? box(header) : null;
  const dockRect = dock ? box(dock) : null;
  const pagePaddingBottom = page
    ? round(parseFloat(getComputedStyle(page).paddingBottom))
    : null;
  const settingsRect = settings ? box(settings) : null;
  const roleRect = roleSwitch ? box(roleSwitch) : null;
  const brandRect = brand ? box(brand) : null;
  const roleInset = roleLinks.length === 2
    ? round(roleLinks[1].getBoundingClientRect().left - roleLinks[0].getBoundingClientRect().right)
    : null;
  const settingsToRole = settingsRect && roleRect
    ? round(settingsRect.left - roleRect.right)
    : null;
  const startButton = document.querySelector(".practice-setup-actions .mobile-row-action");
  const startRect = startButton && visible(startButton) ? box(startButton) : null;
  const startClickable = Boolean(
    startRect
    && headerRect
    && dockRect
    && startRect.top >= headerRect.bottom
    && startRect.bottom <= dockRect.top
    && document.elementFromPoint(
      startRect.left + startRect.width / 2,
      startRect.top + startRect.height / 2,
    )?.closest(".practice-setup-actions .mobile-row-action")
  );

  return {
    route: location.pathname,
    viewport: { width: innerWidth, height: innerHeight },
    documentWidth: document.documentElement.scrollWidth,
    documentHeight: document.documentElement.scrollHeight,
    horizontalOverflow: document.documentElement.scrollWidth > innerWidth,
    header: headerRect,
    dock: dockRect,
    pagePaddingBottom,
    bottomPaddingRequired: dockRect ? round(dockRect.height + 16) : null,
    settings: {
      present: Boolean(settingsRect),
      rect: settingsRect,
      atLeast44: Boolean(settingsRect && settingsRect.width >= 44 && settingsRect.height >= 44),
      sameRowAsRole: Boolean(settingsRect && roleRect
        && Math.abs((settingsRect.top + settingsRect.height / 2)
          - (roleRect.top + roleRect.height / 2)) <= 1),
      afterRole: Boolean(settingsRect && roleRect && settingsRect.left >= roleRect.right),
      roleToSettingsGap: settingsToRole,
    },
    roleSwitch: {
      present: roleLinks.length === 2,
      labels: roleLinks.map(text),
      rect: roleRect,
      brand: brandRect,
      buttonGap: roleInset,
      sameRowAsBrand: Boolean(brandRect && roleRect
        && Math.abs((brandRect.top + brandRect.height / 2)
          - (roleRect.top + roleRect.height / 2)) <= 1),
    },
    buttons: actionButtons,
    buttonSizeFailures,
    textInsetFailures,
    cards,
    cardInsetFailures,
    cardPairs,
    cardGapFailures,
    buttonGapSamples,
    buttonGapFailures,
    equalWidthFailures,
    bankCheckUpdate: (() => {
      const button = document.querySelector(".bank-check-update");
      const row = document.querySelector(".bank-title-row");
      return {
        present: Boolean(button),
        inTitleRow: Boolean(button && row && row.contains(button)),
        oldActionFramePresent: Boolean(document.querySelector(".bank-actions-frame")),
        installEntryInHero: Boolean(document.querySelector(".bank-hero-frame .install-entry")),
        row: row ? box(row) : null,
        button: button ? box(button) : null,
      };
    })(),
    practiceStart: {
      rect: startRect,
      clickable: startClickable,
    },
  };
})()`;

const bottomExpression = `(() => {
  const visible = (element) => {
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== "none"
      && style.visibility !== "hidden"
      && rect.width > 1
      && rect.height > 1;
  };
  const dock = document.querySelector(".mobile-dock");
  if (!dock) return { dock: null, overlaps: [], lastGap: null };
  const dockRect = dock.getBoundingClientRect();
  const controls = [...document.querySelectorAll("button, a, input, select, textarea")]
    .filter(visible)
    .filter((element) => !element.closest(".mobile-dock, .masthead"))
    .filter((element) => getComputedStyle(element).position !== "fixed");
  const rects = controls.map((element) => ({
    element,
    rect: element.getBoundingClientRect(),
  }));
  const overlaps = rects
    .filter(({ rect }) => rect.bottom > dockRect.top + 0.5 && rect.top < dockRect.bottom)
    .map(({ element, rect }) => ({
      label: element.tagName.toLowerCase()
        + (typeof element.className === "string" && element.className
          ? "." + element.className.trim().split(/\\s+/).join(".")
          : ""),
      name: (element.textContent || "").replace(/\\s+/g, " ").trim().slice(0, 48),
      bottom: +rect.bottom.toFixed(2),
    }));
  const lastBottom = rects.length ? Math.max(...rects.map(({ rect }) => rect.bottom)) : null;
  return {
    dock: {
      top: +dockRect.top.toFixed(2),
      height: +dockRect.height.toFixed(2),
    },
    lastClickableBottom: lastBottom === null ? null : +lastBottom.toFixed(2),
    lastGap: lastBottom === null ? null : +(dockRect.top - lastBottom).toFixed(2),
    overlaps,
  };
})()`;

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

const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mobile-round6-"));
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
  pages: [],
  summary: {},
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
  await send("Emulation.setUserAgentOverride", {
    userAgent: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 "
      + "(KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
    platform: "Linux armv8l",
  });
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
        localStorage.setItem("gs_install_prompt_dismissed", "1");
      } catch {}
      addEventListener("DOMContentLoaded", () => {
        const style = document.createElement("style");
        style.textContent = "*,*::before,*::after{animation:none!important;transition:none!important}";
        document.head.append(style);
      });
    })();`,
  });

  for (const pageCase of routeCases) {
    if (pageCase.user) {
      await evaluate(`localStorage.setItem("gs_user", ${JSON.stringify(JSON.stringify(pageCase.user))})`);
    } else {
      await evaluate(`localStorage.removeItem("gs_user")`);
    }
    await navigate(cdp, pageCase.route);
    await waitFor(cdp, `document.querySelector("main.page")`, `${pageCase.route} page`);
    await waitFor(
      cdp,
      `document.documentElement.classList.contains("gs-mobile-fixed-header")`,
      `${pageCase.route} mobile chrome`,
    );
    await delay(300);
    await evaluate("window.scrollTo(0, 0)");

    const screenshot = pageCase.screenshot
      ? `${pageCase.slug}-390x844.png`
      : null;
    if (screenshot) await captureViewport(cdp, screenshot);

    const metrics = await evaluate(measureExpression);
    await evaluate(`(async () => {
      for (let index = 0; index < 5; index += 1) {
        window.scrollTo(0, document.documentElement.scrollHeight);
        await new Promise((done) => requestAnimationFrame(() => done()));
        await new Promise((done) => setTimeout(done, 180));
      }
    })()`);
    const bottom = await evaluate(bottomExpression);
    await evaluate("window.scrollTo(0, 0)");

    if (pageCase.slug === "bank") {
      const row = metrics.bankCheckUpdate.row;
      if (row) {
        await captureClip(cdp, {
          x: Math.max(8, row.left - 4),
          y: Math.max(0, row.top - 8),
          width: Math.min(viewport.width - 16, row.width + 8),
          height: row.height + 16,
        }, "bank-check-update-row-390x844.png");
      }
    }

    report.pages.push({
      ...pageCase,
      user: undefined,
      screenshot,
      metrics,
      bottom,
    });
  }

  report.summary = {
    pageChecks: report.pages.length,
    horizontalOverflowFailures: report.pages.filter(
      (page) => page.metrics.horizontalOverflow,
    ).length,
    settingsEntryFailures: report.pages.filter((page) => (
      !page.metrics.settings.present
      || !page.metrics.settings.atLeast44
      || !page.metrics.settings.sameRowAsRole
      || !page.metrics.settings.afterRole
    )).length,
    roleSwitchFailures: report.pages.filter((page) => (
      !page.metrics.roleSwitch.present
      || !page.metrics.roleSwitch.sameRowAsBrand
      || page.metrics.roleSwitch.buttonGap < 10
    )).length,
    buttonSizeFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.buttonSizeFailures.length,
      0,
    ),
    textInsetFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.textInsetFailures.length,
      0,
    ),
    cardInsetFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.cardInsetFailures.length,
      0,
    ),
    cardGapFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.cardGapFailures.length,
      0,
    ),
    buttonGapFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.buttonGapFailures.length,
      0,
    ),
    equalWidthFailureCount: report.pages.reduce(
      (sum, page) => sum + page.metrics.equalWidthFailures.length,
      0,
    ),
    bottomOverlapCount: report.pages.reduce(
      (sum, page) => sum + page.bottom.overlaps.length,
      0,
    ),
    bottomClearanceFailures: report.pages.filter(
      (page) => page.bottom.lastGap === null || page.bottom.lastGap < 16,
    ).length,
    bankCheckUpdateFailures: report.pages.filter((page) => (
      page.slug === "bank"
      && (
        !page.metrics.bankCheckUpdate.present
        || !page.metrics.bankCheckUpdate.inTitleRow
        || page.metrics.bankCheckUpdate.oldActionFramePresent
        || page.metrics.bankCheckUpdate.installEntryInHero
      )
    )).length,
    pageBottomPaddingFailures: report.pages.filter((page) => (
      page.metrics.pagePaddingBottom === null
      || page.metrics.bottomPaddingRequired === null
      || page.metrics.pagePaddingBottom < page.metrics.bottomPaddingRequired
    )).length,
    practiceStartFailures: report.pages.filter((page) => (
      page.slug === "practice" && !page.metrics.practiceStart.clickable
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
    && resolvedProfile.includes("gaoshu-mobile-round6-")
  ) {
    try {
      rmSync(resolvedProfile, { recursive: true, force: true });
    } catch {
      // Chrome can briefly keep a Crashpad handle open.
    }
  }
  setTimeout(() => process.exit(process.exitCode || 0), 0);
}
