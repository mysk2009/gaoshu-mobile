import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const reportPath = join(rootDir, "tmp", "mobile_exam_fold_report.md");
const screenshotDir = join(rootDir, "tmp");
const previewPort = Number(process.env.PREVIEW_PORT || 4221);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const args = process.argv.slice(2);
const checkIndex = args.indexOf("--check");
const check = checkIndex >= 0 ? Number(args[checkIndex + 1]) : 1;
const append = args.includes("--append");
const seed = JSON.parse(readFileSync(join(rootDir, "public", "seed-questions.json"), "utf8"));

mkdirSync(join(rootDir, "tmp"), { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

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
      // Production preview is still starting.
    }
    await sleep(100);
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

  const waitForEvent = (method, timeoutMs = 30000) => new Promise(
    (resolveEvent, rejectEvent) => {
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
    },
  );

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

async function setViewport(cdp, width, height = 1200) {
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
  await sleep(420);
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

async function openExamMode(cdp) {
  await waitFor(cdp, 'document.querySelector(".practice-mode-grid")', "practice modes");
  await dismissDisclaimer(cdp);
  const clicked = await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".practice-mode-grid > button"))
      .find((item) => item.textContent.includes("历年真题"));
    button?.click();
    return Boolean(button);
  })()`);
  if (!clicked) throw new Error("Exam mode button not found");
  await waitFor(
    cdp,
    'document.querySelectorAll(".mobile-exam-year-card").length >= 4',
    "mobile exam year cards",
  );
}

async function screenshot(cdp, name) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  const path = join(screenshotDir, name);
  writeFileSync(path, Buffer.from(shot.data, "base64"));
  return { path, bytes: statSync(path).size };
}

async function historyBack(cdp) {
  const history = await cdp.send("Page.getNavigationHistory");
  if (history.currentIndex <= 0) throw new Error("No previous browser history entry");
  await cdp.send("Page.navigateToHistoryEntry", {
    entryId: history.entries[history.currentIndex - 1].id,
  });
  await sleep(500);
}

function expectedYearGroups(year) {
  const groups = new Map();
  seed.forEach((question) => {
    if (Number(question.exam_year) !== year || !question.exam_org) return;
    groups.set(question.exam_org, (groups.get(question.exam_org) || 0) + 1);
  });
  return Object.fromEntries(groups);
}

function allYearCounts() {
  const groups = new Map();
  seed.forEach((question) => {
    if (question.exam_year == null || !question.exam_org) return;
    const year = Number(question.exam_year);
    groups.set(year, (groups.get(year) || 0) + 1);
  });
  return Object.fromEntries([...groups.entries()].sort((left, right) => right[0] - left[0]));
}

async function runCheck1(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  return cdp.evaluate(`(() => {
    const visible = Array.from(document.querySelectorAll(".mobile-exam-year-card"))
      .filter((card) => card.offsetParent !== null);
    return {
      visibleCount: visible.length,
      years: visible.map((card) => ({
        year: Number(card.dataset.examYear),
        text: card.innerText.replace(/\\s+/g, " ").trim(),
      })),
    };
  })()`);
}

async function runCheck2(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  return cdp.evaluate(`(() => {
    const button = document.querySelector(".mobile-exam-older-toggle");
    const panel = document.querySelector(".mobile-exam-older-years");
    return {
      buttonText: button?.innerText.replace(/\\s+/g, " ").trim() || "",
      ariaExpanded: button?.getAttribute("aria-expanded") || "",
      panelHiddenAttr: panel?.hidden ?? null,
      panelOffsetParentIsNull: panel?.offsetParent === null,
      panelHeight: panel ? Math.round(panel.getBoundingClientRect().height * 10) / 10 : null,
    };
  })()`);
}

async function runCheck3(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  const buttonText = await cdp.evaluate(
    'document.querySelector(".mobile-exam-older-toggle")?.innerText.replace(/\\s+/g, " ").trim()',
  );
  await cdp.evaluate('document.querySelector(".mobile-exam-older-toggle")?.click()');
  await waitFor(
    cdp,
    '!document.querySelector(".mobile-exam-older-years")?.hidden',
    "older years expanded",
  );
  return cdp.evaluate(`(() => {
    const visible = Array.from(document.querySelectorAll(".mobile-exam-year-card"))
      .filter((card) => card.offsetParent !== null);
    return {
      buttonBeforeExpand: ${JSON.stringify(buttonText)},
      ariaExpanded: document.querySelector(".mobile-exam-older-toggle")
        ?.getAttribute("aria-expanded") || "",
      visibleCardCount: visible.length,
      distinctYearCount: new Set(visible.map((card) => card.dataset.examYear)).size,
      years: visible.map((card) => Number(card.dataset.examYear)),
    };
  })()`);
}

async function runCheck4(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  await cdp.evaluate('document.querySelector(".mobile-exam-older-toggle")?.click()');
  await waitFor(
    cdp,
    '!document.querySelector(".mobile-exam-older-years")?.hidden',
    "older years expanded for 2021",
  );
  await cdp.evaluate(
    'document.querySelector(".mobile-exam-year-card[data-exam-year=\\"2021\\"]")?.click()',
  );
  await waitFor(cdp, 'location.pathname === "/exam/2021"', "2021 year route");
  await waitFor(cdp, 'document.querySelector(".exam-year-hero h1")', "2021 year heading");
  return cdp.evaluate(`(() => ({
    pathname: location.pathname,
    documentTitle: document.title,
    heading: document.querySelector(".exam-year-hero h1")?.textContent.trim() || "",
    hasAllQuestionsControl: Array.from(document.querySelectorAll("button"))
      .some((button) => button.textContent.includes("全选本年")),
  }))()`);
}

async function runCheck5(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/exam/2021");
  await waitFor(cdp, 'document.querySelectorAll(".exam-year-question").length > 0', "2021 questions");
  await dismissDisclaimer(cdp);
  const groups = await cdp.evaluate(`(() => Object.fromEntries(
    Array.from(document.querySelectorAll(".exam-year-group")).map((group) => [
      group.dataset.paper,
      Number(group.querySelectorAll(".exam-year-question").length),
    ])
  ))()`);
  await cdp.evaluate(`(() => {
    document.querySelectorAll(".exam-year-question input:checked").forEach((input) => input.click());
  })()`);
  await waitFor(cdp, 'document.querySelector(".exam-year-toolbar")?.innerText.includes("已选 0")', "cleared year selection");
  await cdp.evaluate(`(() => {
    document.querySelectorAll(".exam-year-question input").forEach((input, index) => {
      if (index < 3) input.click();
    });
  })()`);
  await waitFor(cdp, 'document.querySelector(".exam-year-toolbar")?.innerText.includes("已选 3")', "three year questions selected");
  const selectedBeforePractice = await cdp.evaluate(`Array.from(
    document.querySelectorAll(".exam-year-question.is-checked")
  ).map((row) => row.dataset.questionId)`);
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("练习选中的 3 道"))?.click()`);
  await waitFor(
    cdp,
    'location.pathname.startsWith("/practice/") && location.pathname !== "/practice/start"',
    "selected year practice route",
  );
  const practiceIds = await cdp.evaluate(
    'JSON.parse(localStorage.getItem("gs_practice") || "{}").ids || []',
  );
  const expected = expectedYearGroups(2021);
  const expectedTotal = Object.values(expected).reduce((sum, count) => sum + count, 0);
  return {
    uiGroupCounts: groups,
    expectedGroupCounts: expected,
    uiTotal: Object.values(groups).reduce((sum, count) => sum + count, 0),
    expectedTotal,
    allYearCounts: allYearCounts(),
    selectedBeforePractice,
    practiceIds,
    practiceIdsMatch: practiceIds.length === selectedBeforePractice.length &&
      practiceIds.every((id, index) => id === selectedBeforePractice[index]),
  };
}

async function runCheck6(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/exam/2021");
  await waitFor(cdp, 'document.querySelectorAll(".exam-year-question").length > 0', "2021 questions for select all");
  await dismissDisclaimer(cdp);
  const total = await cdp.evaluate('document.querySelectorAll(".exam-year-question").length');
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("全选本年"))?.click()`);
  await waitFor(cdp, 'document.querySelector(".exam-year-toolbar")?.innerText.includes("已选 0")', "year selection cleared");
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("全选本年"))?.click()`);
  await waitFor(cdp, `document.querySelectorAll(".exam-year-question input:checked").length === ${total}`, "year selection restored");
  const selectedAllCount = await cdp.evaluate(
    'document.querySelectorAll(".exam-year-question input:checked").length',
  );
  const allIds = await cdp.evaluate(
    'Array.from(document.querySelectorAll(".exam-year-question")).map((row) => row.dataset.questionId)',
  );
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("练习选中的"))?.click()`);
  await waitFor(cdp, 'location.pathname.startsWith("/practice/") && location.pathname !== "/practice/start"', "selected all practice route");
  const selectedPracticeIds = await cdp.evaluate(
    'JSON.parse(localStorage.getItem("gs_practice") || "{}").ids || []',
  );

  await navigate(cdp, "/exam/2021");
  await waitFor(cdp, 'document.querySelectorAll(".exam-year-question").length > 0', "year page reloaded");
  await dismissDisclaimer(cdp);
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("本年全部练习"))?.click()`);
  await waitFor(cdp, 'location.pathname.startsWith("/practice/") && location.pathname !== "/practice/start"', "whole year practice route");
  const wholeYearIds = await cdp.evaluate(
    'JSON.parse(localStorage.getItem("gs_practice") || "{}").ids || []',
  );
  return {
    total,
    selectedAllCount,
    selectedPracticeCount: selectedPracticeIds.length,
    selectedPracticeMatchesAll: selectedPracticeIds.length === allIds.length &&
      selectedPracticeIds.every((id, index) => id === allIds[index]),
    wholeYearPracticeCount: wholeYearIds.length,
    wholeYearMatchesAll: wholeYearIds.length === allIds.length &&
      wholeYearIds.every((id, index) => id === allIds[index]),
  };
}

async function runCheck7(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  await cdp.evaluate('document.querySelector(".mobile-exam-older-toggle")?.click()');
  await waitFor(cdp, '!document.querySelector(".mobile-exam-older-years")?.hidden', "older years expanded for browser back");
  await cdp.evaluate(
    'document.querySelector(".mobile-exam-year-card[data-exam-year=\\"2021\\"]")?.click()',
  );
  await waitFor(cdp, 'location.pathname === "/exam/2021"', "2021 route before browser back");
  const beforeBack = await cdp.evaluate("location.pathname");
  await historyBack(cdp);
  await waitFor(cdp, 'location.pathname === "/practice/start"', "browser back to list");
  await waitFor(cdp, 'document.querySelectorAll(".mobile-exam-year-card").length >= 4', "year list restored");
  return cdp.evaluate(`(() => ({
    beforeBack: ${JSON.stringify(beforeBack)},
    afterBackPathname: location.pathname,
    afterBackSearch: location.search,
    visibleYearCards: Array.from(document.querySelectorAll(".mobile-exam-year-card"))
      .filter((card) => card.offsetParent !== null).length,
  }))()`);
}

async function runCheck8(cdp) {
  const results = {};
  for (const width of [375, 320]) {
    await setViewport(cdp, width);
    await navigate(cdp, "/practice/start");
    await openExamMode(cdp);
    results[width] = await cdp.evaluate(`(() => {
      const cards = Array.from(document.querySelectorAll(".mobile-exam-year-card"))
        .filter((card) => card.offsetParent !== null);
      const textNodes = Array.from(document.querySelectorAll(
        ".mobile-exam-year-number, .mobile-exam-year-stats > span"
      )).filter((node) => node.offsetParent !== null);
      return {
        documentOverflow: document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
        cardOverflow: cards.map((card) => card.scrollWidth - card.clientWidth),
        badTextNodes: textNodes.filter((node) =>
          node.scrollWidth > node.clientWidth + 1 ||
          !getComputedStyle(node).whiteSpace.startsWith("nowrap")
        ).map((node) => node.innerText.replace(/\\s+/g, " ").trim()),
        cardWidths: cards.map((card) => Math.round(card.getBoundingClientRect().width)),
      };
    })()`);
  }
  return results;
}

async function runCheck9(cdp) {
  const results = {};
  for (const width of [375, 320]) {
    await setViewport(cdp, width);
    await navigate(cdp, "/practice/start");
    await waitFor(
      cdp,
      'document.querySelectorAll(".practice-mode-grid > button").length === 4',
      "four practice modes for top check",
    );
    await dismissDisclaimer(cdp);
    await sleep(100);
    results[width] = await cdp.evaluate(`(() => {
      const grid = document.querySelector(".practice-mode-grid");
      const buttons = Array.from(grid?.querySelectorAll(":scope > button") || []);
      return {
        labels: buttons.map((button) => button.textContent.trim()),
        top: buttons.map((button) =>
          Math.round(button.getBoundingClientRect().top * 10) / 10
        ),
        sameTop: buttons.length === 4 && buttons.every((button) =>
          Math.round(button.getBoundingClientRect().top * 10) ===
          Math.round(buttons[0].getBoundingClientRect().top * 10)
        ),
      };
    })()`);
  }
  return results;
}

async function runCheck11(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/practice/start");
  await openExamMode(cdp);
  const defaultShot = await screenshot(cdp, "mobile_exam_fold_01_default_375.png");

  await cdp.evaluate('document.querySelector(".mobile-exam-older-toggle")?.click()');
  await waitFor(cdp, '!document.querySelector(".mobile-exam-older-years")?.hidden', "older years expanded for screenshot");
  await cdp.evaluate('document.querySelector(".mobile-exam-older-toggle")?.scrollIntoView({block: "start"})');
  await sleep(180);
  const expandedShot = await screenshot(cdp, "mobile_exam_fold_02_expanded_375.png");

  await cdp.evaluate(
    'document.querySelector(".mobile-exam-year-card[data-exam-year=\\"2021\\"]")?.click()',
  );
  await waitFor(cdp, 'location.pathname === "/exam/2021"', "year page for screenshot");
  await waitFor(cdp, 'document.querySelector(".exam-year-hero h1")', "year page heading for screenshot");
  const yearShot = await screenshot(cdp, "mobile_exam_fold_03_year_2021_375.png");
  return { defaultShot, expandedShot, yearShot };
}

async function runDesktopSanity(cdp) {
  await setViewport(cdp, 1024, 900);
  await navigate(cdp, "/practice/start");
  await waitFor(
    cdp,
    'document.querySelectorAll(".practice-mode-grid > button").length === 4',
    "desktop practice modes",
  );
  await dismissDisclaimer(cdp);
  await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(".practice-mode-grid > button"))
      .find((item) => item.textContent.includes("历年真题"));
    button?.click();
  })()`);
  await waitFor(cdp, 'document.querySelectorAll(".exam-paper-button").length > 0', "desktop exam papers");
  return cdp.evaluate(`(() => ({
    viewportWidth: innerWidth,
    desktopPaperCount: document.querySelectorAll(".exam-paper-button").length,
    mobileYearCardCount: document.querySelectorAll(".mobile-exam-year-card").length,
    mobileYearBrowserVisible: Boolean(
      document.querySelector(".mobile-exam-year-browser")?.offsetParent
    ),
  }))()`);
}

function runBuildCheck() {
  const result = spawnSync("npm.cmd", ["run", "build"], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
    shell: true,
  });
  return {
    command: "npm.cmd run build",
    exitCode: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
}

function checkTitle(index) {
  return {
    1: "默认状态只显示最新 4 个年份",
    2: "折叠区存在且默认收起",
    3: "展开后出现全部年份",
    4: "点击年份进入独立年份页",
    5: "年份页题数、卷别分组与勾选练习 ID",
    6: "全选本年、练习选中和本年全部练习",
    7: "浏览器返回键回到年份列表",
    8: "375 和 320 宽度年份卡片无溢出",
    9: "四个模式按钮仍在同一行",
    10: "npm run build 通过",
    11: "375 宽度三张截图",
  }[index] || `验收 ${index}`;
}

function appendResult(output) {
  if (!append) return;
  if (!existsSync(reportPath)) {
    appendFileSync(
      reportPath,
      "# 手机端历年真题按年份折叠报告\n\n" +
      `- 仓库：\`${rootDir}\`\n` +
      `- 基线 commit：\`fb52b5df84acdf52592b06b555e1f602f81ec3c7\`\n` +
      "- 回滚 tag：`mobile-v2.2-before-exam-year-fold-20261208`\n\n",
      "utf8",
    );
  }
  const command = check === 10
    ? "npm.cmd run build"
    : `node scripts/verify-mobile-exam-year-fold.mjs --check ${check} --append`;
  appendFileSync(
    reportPath,
    `## ${check}. ${checkTitle(check)}\n\n` +
    `**命令**\n\n\`\`\`powershell\n${command}\n\`\`\`\n\n` +
    "**原始输出**\n\n```json\n" +
    `${JSON.stringify(output, null, 2)}\n` +
    "```\n\n",
    "utf8",
  );
}

async function main() {
  let output;
  if (check === 10) {
    output = runBuildCheck();
  } else if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12].includes(check)) {
    throw new Error(`Unsupported check: ${check}`);
  } else {
    const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
    const preview = spawn(
      process.execPath,
      [viteBin, "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
      { cwd: rootDir, windowsHide: true, stdio: "ignore" },
    );
    const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-exam-year-fold-"));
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
    try {
      await waitForHttp(previewUrl);
      const activePortFile = join(profileDir, "DevToolsActivePort");
      await waitForFile(activePortFile);
      const devToolsPort = Number(readFileSync(activePortFile, "utf8").split(/\r?\n/)[0]);
      const cdp = await connectCdp(devToolsPort);
      await cdp.send("Page.enable");
      await cdp.send("Runtime.enable");
      const checks = {
        1: runCheck1,
        2: runCheck2,
        3: runCheck3,
        4: runCheck4,
        5: runCheck5,
        6: runCheck6,
        7: runCheck7,
        8: runCheck8,
        9: runCheck9,
        11: runCheck11,
        12: runDesktopSanity,
      };
      output = await checks[check](cdp);
      cdp.socket.close();
    } finally {
      stopProcess(chrome);
      stopProcess(preview);
      await sleep(180);
      if (resolve(profileDir).startsWith(resolve(tmpdir()))) {
        rmSync(profileDir, { recursive: true, force: true });
      }
    }
  }

  appendResult(output);
  console.log(JSON.stringify({ check, checkTitle: checkTitle(check), output }, null, 2));
  if (check === 10 && output.exitCode !== 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
