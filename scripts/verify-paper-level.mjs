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
const reportPath = join(rootDir, "tmp", "paper_level_report.md");
const screenshotDir = join(rootDir, "tmp");
const previewPort = Number(process.env.PAPER_LEVEL_PREVIEW_PORT || 4241);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const args = process.argv.slice(2);
const checkIndex = args.indexOf("--check");
const check = checkIndex >= 0 ? Number(args[checkIndex + 1]) : 1;
const append = args.includes("--append");
const targetYear = 2021;
const targetPaper = "考研数学（二）";
const encodedTargetPaper = encodeURIComponent(targetPaper);
const targetPaperPath = `/exam/${targetYear}/${encodedTargetPaper}`;
const rawTokens = ["\\lim", "\\int", "^{", "_{"];

mkdirSync(join(rootDir, "tmp"), { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

function assert(condition, message) {
  if (!condition) throw new Error(message);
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

async function waitForHttp(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Vite preview is still starting.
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

async function openYearPage(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, `/exam/${targetYear}`);
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-paper-card").length === 4',
    "2021 paper cards",
  );
  await dismissDisclaimer(cdp);
  await cdp.evaluate("document.fonts.ready.then(() => true)");
}

async function openTargetPaper(cdp) {
  await openYearPage(cdp);
  await cdp.evaluate(`document.querySelector('.exam-paper-card[data-paper="${targetPaper}"]')?.click()`);
  await waitFor(
    cdp,
    `decodeURIComponent(location.pathname) === ${JSON.stringify(`/exam/${targetYear}/${targetPaper}`)}`,
    "target paper route",
  );
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-year-question").length === 13',
    "13 questions in target paper",
  );
  await dismissDisclaimer(cdp);
  await cdp.evaluate("document.fonts.ready.then(() => true)");
}

async function clickButton(cdp, selector, text) {
  const clicked = await cdp.evaluate(`(() => {
    const button = Array.from(document.querySelectorAll(${JSON.stringify(selector)}))
      .find((item) => item.textContent.includes(${JSON.stringify(text)}));
    button?.click();
    return Boolean(button);
  })()`);
  if (!clicked) throw new Error(`Button not found: ${text}`);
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

async function runCheck1(cdp) {
  await openYearPage(cdp);
  const result = await cdp.evaluate(`(() => ({
    pathname: location.pathname,
    heading: document.querySelector(".exam-year-hero h1")?.textContent.trim() || "",
    questionElementCount: document.querySelectorAll(".exam-year-question").length,
    questionCheckboxCount: document.querySelectorAll(
      '.exam-year-question input[type="checkbox"]'
    ).length,
    paperCardCount: document.querySelectorAll(".exam-paper-card").length,
  }))()`);
  assert(result.pathname === `/exam/${targetYear}`, "Year page pathname mismatch");
  assert(result.questionElementCount === 0, "Year page must render zero question elements");
  assert(result.questionCheckboxCount === 0, "Year page must render zero question checkboxes");
  return result;
}

async function runCheck2(cdp) {
  await openYearPage(cdp);
  const result = await cdp.evaluate(`(() => ({
    pathname: location.pathname,
    paperCardCount: document.querySelectorAll(".exam-paper-card").length,
    paperNames: Array.from(document.querySelectorAll(".exam-paper-card"))
      .map((card) => card.dataset.paper),
  }))()`);
  assert(result.paperCardCount === 4, "2021 should have four paper cards");
  assert(result.paperNames.length === 4, "Paper name count mismatch");
  return result;
}

async function runCheck3(cdp) {
  await openYearPage(cdp);
  const result = await cdp.evaluate(`(() => ({
    cards: Array.from(document.querySelectorAll(".exam-paper-card")).map((card) => ({
      paper: card.dataset.paper,
      text: card.innerText.replace(/\\s+/g, " ").trim(),
      subtitle: card.querySelector(".exam-paper-card-subtitle")?.textContent.trim() || "",
      countText: card.querySelector(".exam-paper-card-count")?.textContent.trim() || "",
      hasArrow: Boolean(card.querySelector(".exam-paper-card-arrow")),
    })),
  }))()`);
  assert(result.cards.length === 4, "Expected four paper card texts");
  for (const card of result.cards) {
    assert(card.text.includes(card.paper), `${card.paper} text missing paper name`);
    assert(card.text.includes(card.countText), `${card.paper} text missing count`);
    assert(card.hasArrow, `${card.paper} is missing its arrow`);
    assert(["考研", "竞赛"].includes(card.subtitle), `${card.paper} subtitle is invalid`);
  }
  return result;
}

async function runCheck4(cdp) {
  await openYearPage(cdp);
  await cdp.evaluate(`document.querySelector('.exam-paper-card[data-paper="${targetPaper}"]')?.click()`);
  await waitFor(
    cdp,
    `decodeURIComponent(location.pathname) === ${JSON.stringify(`/exam/${targetYear}/${targetPaper}`)}`,
    "encoded target paper route",
  );
  const result = await cdp.evaluate(`(() => ({
    pathname: location.pathname,
    decodedPathname: decodeURIComponent(location.pathname),
    encodedPaperSegment: location.pathname.split("/").at(-1),
    expectedEncodedPaperSegment: ${JSON.stringify(encodedTargetPaper)},
    expectedEncodedPathname: ${JSON.stringify(targetPaperPath)},
  }))()`);
  assert(result.pathname === targetPaperPath, "Paper route is not URL encoded as expected");
  assert(
    result.encodedPaperSegment === encodedTargetPaper,
    "Encoded paper segment mismatch",
  );
  return result;
}

async function runCheck5(cdp) {
  await navigate(cdp, targetPaperPath);
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-year-question").length === 13',
    "13 paper questions",
  );
  await dismissDisclaimer(cdp);
  const result = await cdp.evaluate(`(() => ({
    pathname: location.pathname,
    questionCount: document.querySelectorAll(".exam-year-question").length,
    checkboxCount: document.querySelectorAll(
      '.exam-year-question input[type="checkbox"]'
    ).length,
    firstQuestionIds: Array.from(document.querySelectorAll(".exam-year-question"))
      .slice(0, 3)
      .map((item) => item.dataset.questionId),
  }))()`);
  assert(result.questionCount === 13, "Target paper should render 13 questions");
  assert(result.checkboxCount === 13, "Every target paper question needs a checkbox");
  return result;
}

async function runCheck6(cdp) {
  await openTargetPaper(cdp);
  await cdp.evaluate(`
    document.querySelectorAll('.exam-year-question input[type="checkbox"]')
      .forEach((input) => {
        if (input.checked) input.click();
      })
  `);
  await waitFor(
    cdp,
    'document.querySelector(".exam-paper-page .exam-year-toolbar")?.innerText.includes("已选 0 / 13 道")',
    "paper selection cleared",
  );
  await clickButton(cdp, ".exam-paper-page .exam-year-toolbar button", "全选本卷");
  await waitFor(
    cdp,
    'document.querySelector(".exam-paper-page .exam-year-toolbar")?.innerText.includes("已选 13 / 13 道")',
    "all paper questions selected",
  );
  const result = await cdp.evaluate(`(() => ({
    toolbarText: document.querySelector(".exam-paper-page .exam-year-toolbar")
      ?.innerText.replace(/\\s+/g, " ").trim() || "",
    checkedCount: Array.from(document.querySelectorAll(
      '.exam-year-question input[type="checkbox"]'
    )).filter((input) => input.checked).length,
    questionCount: document.querySelectorAll(".exam-year-question").length,
  }))()`);
  assert(result.checkedCount === 13, "All paper questions should be checked");
  assert(result.toolbarText.includes("已选 13 / 13 道"), "Toolbar selection count mismatch");
  return result;
}

async function runCheck7(cdp) {
  await openTargetPaper(cdp);
  await clickButton(cdp, ".exam-paper-page .exam-year-toolbar button", "本卷全部练习");
  await waitFor(
    cdp,
    'location.pathname.startsWith("/practice/")',
    "all-paper practice route",
  );
  const result = await cdp.evaluate(`(() => {
    let practice = null;
    try { practice = JSON.parse(localStorage.getItem("gs_practice") || "null"); }
    catch {}
    return {
      pathname: location.pathname,
      practiceIdCount: practice?.ids?.length || 0,
      firstThreeQuestionIds: (practice?.ids || []).slice(0, 3),
      source: practice?.source || "",
    };
  })()`);
  assert(result.practiceIdCount === 13, "All-paper practice should contain 13 ids");
  assert(result.firstThreeQuestionIds.length === 3, "First three practice ids are missing");
  return result;
}

async function runCheck8(cdp) {
  await openTargetPaper(cdp);
  await clickButton(cdp, ".exam-paper-page .exam-year-back", "返回");
  await waitFor(
    cdp,
    `location.pathname === "/exam/${targetYear}"`,
    "returned to paper list",
  );
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-paper-card").length === 4',
    "returned paper cards",
  );
  const result = await cdp.evaluate(`(() => ({
    pathname: location.pathname,
    paperCardCount: document.querySelectorAll(".exam-paper-card").length,
    questionElementCount: document.querySelectorAll(".exam-year-question").length,
  }))()`);
  assert(result.pathname === `/exam/${targetYear}`, "Back link did not return to paper list");
  assert(result.paperCardCount === 4, "Returned paper cards missing");
  assert(result.questionElementCount === 0, "Returned paper list should show no questions");
  return result;
}

async function runCheck9(cdp) {
  await openYearPage(cdp);
  await clickButton(cdp, ".exam-year-page > .exam-year-toolbar button", "全选本年");
  await waitFor(
    cdp,
    'document.querySelector(".exam-year-page > .exam-year-toolbar")?.innerText.includes("已选 64 / 64 道")',
    "all 64 year questions selected",
  );
  const result = await cdp.evaluate(`(() => ({
    toolbarText: document.querySelector(".exam-year-page > .exam-year-toolbar")
      ?.innerText.replace(/\\s+/g, " ").trim() || "",
    selectedCount: 64,
    totalCount: 64,
    paperCardCount: document.querySelectorAll(".exam-paper-card").length,
    questionElementCount: document.querySelectorAll(".exam-year-question").length,
  }))()`);
  assert(result.toolbarText.includes("已选 64 / 64 道"), "Year full-selection count is not 64");
  assert(result.questionElementCount === 0, "Year page still renders questions");
  return result;
}

async function runCheck10(cdp) {
  await openTargetPaper(cdp);
  const result = await cdp.evaluate(`(() => {
    const tokens = ${JSON.stringify(rawTokens)};
    return {
      pathname: location.pathname,
      katexCount: document.querySelectorAll(".katex").length,
      formulaFallbackCount: document.querySelectorAll(".formula-fallback").length,
      rawTokenMatchesInBody: Object.fromEntries(
        tokens.map((token) => [token, document.body.innerText.includes(token)])
      ),
      sampleText: Array.from(document.querySelectorAll(".exam-year-stem"))
        .slice(0, 2)
        .map((node) => node.innerText.replace(/\\s+/g, " ").trim()),
    };
  })()`);
  assert(result.katexCount > 0, "No KaTeX formulas were rendered");
  assert(
    Object.values(result.rawTokenMatchesInBody).every((matched) => matched === false),
    "Page innerText contains raw LaTeX source tokens",
  );
  return result;
}

async function runCheck11(cdp) {
  await openYearPage(cdp);
  const year = await cdp.evaluate(`(() => ({
    viewportWidth: innerWidth,
    pathname: location.pathname,
    documentClientWidth: document.documentElement.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentOverflow: document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    bodyOverflow: document.body.scrollWidth - innerWidth,
  }))()`);
  year.screenshot = await screenshot(cdp, "paper_level_year_375.png");

  await openTargetPaper(cdp);
  const paper = await cdp.evaluate(`(() => ({
    viewportWidth: innerWidth,
    pathname: location.pathname,
    documentClientWidth: document.documentElement.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentOverflow: document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    bodyOverflow: document.body.scrollWidth - innerWidth,
  }))()`);
  paper.screenshot = await screenshot(cdp, "paper_level_paper_375.png");

  assert(year.viewportWidth === 375, "Year-page viewport is not 375px");
  assert(paper.viewportWidth === 375, "Paper-page viewport is not 375px");
  assert(year.documentOverflow === 0, "Year page has horizontal overflow");
  assert(paper.documentOverflow === 0, "Paper page has horizontal overflow");
  assert(year.bodyOverflow <= 0, "Year page body has horizontal overflow");
  assert(paper.bodyOverflow <= 0, "Paper page body has horizontal overflow");
  return { year, paper };
}

function runBuildCheck() {
  const result = spawnSync("npm.cmd", ["run", "build"], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
    shell: true,
  });
  const output = {
    command: "npm.cmd run build",
    exitCode: result.status,
    stdout: result.stdout || "",
    stderr: result.stderr || "",
  };
  assert(output.exitCode === 0, `npm run build failed with exit code ${output.exitCode}`);
  return output;
}

function checkTitle(index) {
  return {
    1: "年份页没有任何题目卡片，题目元素数量为 0",
    2: "2021 年卷别卡片数量为 4",
    3: "每个卷别卡片显示卷名、题数、箭头和单一副标题",
    4: "考研数学（二）路由参数已 URL 编码",
    5: "考研数学（二）题目页显示 13 道题且每题带勾选框",
    6: "全选本卷选中 13 道",
    7: "本卷全部练习进入 13 道题的练习单",
    8: "返回链接回到 2021 年卷别列表",
    9: "年份页全选本年按全年 64 道计算",
    10: "公式正常渲染且页面 innerText 无 LaTeX 源码",
    11: "375 宽度下年份页和题目页均无横向溢出",
    12: "npm run build 通过",
  }[index] || `验收 ${index}`;
}

function initReport() {
  if (existsSync(reportPath)) return;
  const commit = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: rootDir,
    encoding: "utf8",
    windowsHide: true,
  }).stdout.trim();
  appendFileSync(
    reportPath,
    "# 手机端历年真题三级结构验收报告\n\n" +
    `- 仓库：\`${rootDir}\`\n` +
    `- 代码基线 commit：\`${commit}\`\n` +
    "- 回滚 tag：`mobile-v2.6-before-paper-level-20261209`\n" +
    "- 修改范围：手机端年份页、卷别列表、卷别题目页与路由\n" +
    "- 浏览器验收：Chrome headless，375 × 1200\n\n",
    "utf8",
  );
}

function appendResult(output) {
  if (!append) return;
  initReport();
  const command = check === 12
    ? "npm.cmd run build"
    : `node scripts/verify-paper-level.mjs --check ${check} --append`;
  appendFileSync(
    reportPath,
    `## ${check}. ${checkTitle(check)}\n\n` +
    "**命令**\n\n" +
    `\`\`\`powershell\n${command}\n\`\`\`\n\n` +
    "**原始输出**\n\n" +
    "```json\n" +
    `${JSON.stringify({ check, status: "PASS", output }, null, 2)}\n` +
    "```\n\n",
    "utf8",
  );
}

async function main() {
  let output;
  if (check === 12) {
    output = runBuildCheck();
  } else if (![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].includes(check)) {
    throw new Error(`Unsupported check: ${check}`);
  } else {
    const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
    const preview = spawn(
      process.execPath,
      [
        viteBin,
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        String(previewPort),
        "--strictPort",
      ],
      { cwd: rootDir, windowsHide: true, stdio: "ignore" },
    );
    const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-paper-level-"));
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
      output = await {
        1: runCheck1,
        2: runCheck2,
        3: runCheck3,
        4: runCheck4,
        5: runCheck5,
        6: runCheck6,
        7: runCheck7,
        8: runCheck8,
        9: runCheck9,
        10: runCheck10,
        11: runCheck11,
      }[check](cdp);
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
  console.log(JSON.stringify({
    check,
    checkTitle: checkTitle(check),
    status: "PASS",
    output,
  }, null, 2));
}

main().catch((error) => {
  console.error(`FAIL: ${error.stack || error.message}`);
  process.exitCode = 1;
});
