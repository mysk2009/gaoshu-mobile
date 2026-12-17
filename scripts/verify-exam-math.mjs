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
const reportPath = join(rootDir, "tmp", "exam_math_report.md");
const screenshotDir = join(rootDir, "tmp");
const previewPort = Number(process.env.EXAM_MATH_PREVIEW_PORT || 4232);
const previewUrl = `http://127.0.0.1:${previewPort}/`;
const chromePath = process.env.CHROME_PATH ||
  "C:/Program Files/Google/Chrome/Application/chrome.exe";
const args = process.argv.slice(2);
const checkIndex = args.indexOf("--check");
const check = checkIndex >= 0 ? Number(args[checkIndex + 1]) : 1;
const append = args.includes("--append");
const rawTokens = ["\\lim", "\\int", "^{", "_{"];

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
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent:
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 " +
      "(KHTML, like Gecko) Chrome/126.0 Mobile Safari/537.36",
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

async function prepareYearPage(cdp) {
  await setViewport(cdp, 375);
  await navigate(cdp, "/exam/2021");
  await waitFor(
    cdp,
    'document.querySelectorAll(".exam-year-question").length > 0',
    "2021 exam questions",
  );
  await dismissDisclaimer(cdp);
  await cdp.evaluate("document.fonts.ready.then(() => true)");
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

async function screenshotClip(cdp, name, clip) {
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: true,
    fromSurface: true,
    clip: { ...clip, scale: 1 },
  });
  const path = join(screenshotDir, name);
  writeFileSync(path, Buffer.from(shot.data, "base64"));
  return { path, bytes: statSync(path).size };
}

async function runCheck1(cdp) {
  await prepareYearPage(cdp);
  await cdp.evaluate(`(() => {
    const row = document.querySelector(
      '.exam-year-question[data-question-id="GS1-03-4504"]'
    );
    row?.scrollIntoView({ block: "center" });
  })()`);
  await sleep(180);
  const result = await cdp.evaluate(`(() => {
    const row = document.querySelector(
      '.exam-year-question[data-question-id="GS1-03-4504"]'
    );
    const stem = row?.querySelector(".exam-year-stem");
    const tokens = ${JSON.stringify(rawTokens)};
    return {
      viewportWidth: innerWidth,
      questionFound: Boolean(row),
      stemText: stem?.innerText.replace(/\\s+/g, " ").trim() || "",
      katexCount: stem?.querySelectorAll(".katex").length || 0,
      formulaFallbackCount: stem?.querySelectorAll(".formula-fallback").length || 0,
      rawTokenMatchesInBody: Object.fromEntries(
        tokens.map((token) => [token, document.body.innerText.includes(token)])
      ),
    };
  })()`);
  result.screenshot = await screenshot(cdp, "exam_math_01_formula_list_375.png");
  return result;
}

async function runCheck2(cdp) {
  await prepareYearPage(cdp);
  await cdp.evaluate(`(() => {
    const row = document.querySelector(
      '.exam-year-question[data-question-id="GS1-03-2789"]'
    );
    row?.scrollIntoView({ block: "center" });
  })()`);
  await sleep(180);
  const result = await cdp.evaluate(`(() => {
    const row = document.querySelector(
      '.exam-year-question[data-question-id="GS1-03-2789"]'
    );
    const stem = row?.querySelector(".exam-year-stem");
    if (!stem) return { questionFound: false };
    const style = getComputedStyle(stem);
    const stemRect = stem.getBoundingClientRect();
    const clipBottom = stemRect.top + stem.clientHeight;
    const formulas = Array.from(
      stem.querySelectorAll(".formula-inline, .formula-display")
    );
    const crossingFormulas = formulas.filter((formula) => {
      const rect = formula.getBoundingClientRect();
      return rect.top < clipBottom && rect.bottom > clipBottom + 1;
    });
    const tokens = ${JSON.stringify(rawTokens)};
    return {
      viewportWidth: innerWidth,
      questionFound: true,
      display: style.display,
      webkitBoxOrient: style.webkitBoxOrient,
      webkitLineClamp: style.webkitLineClamp,
      overflow: style.overflow,
      lineHeightPx: Number.parseFloat(style.lineHeight),
      clientHeightPx: stem.clientHeight,
      scrollHeightPx: stem.scrollHeight,
      clipped: stem.scrollHeight > stem.clientHeight,
      formulaCount: formulas.length,
      formulaAtomic: formulas.every((formula) =>
        formula.classList.contains("formula-inline") ||
        formula.classList.contains("formula-display")
      ),
      formulaCrossingClipBoundaryCount: crossingFormulas.length,
      formulaFallbackCount: stem.querySelectorAll(".formula-fallback").length,
      rawTokenMatchesInBody: Object.fromEntries(
        tokens.map((token) => [token, document.body.innerText.includes(token)])
      ),
    };
  })()`);
  result.screenshot = await screenshot(cdp, "exam_math_02_list_clamp_375.png");
  const rowRect = await cdp.evaluate(`(() => {
    const row = document.querySelector(
      '.exam-year-question[data-question-id="GS1-03-2789"]'
    );
    if (!row) return null;
    const rect = row.getBoundingClientRect();
    return {
      x: Math.max(0, rect.left + scrollX - 6),
      y: Math.max(0, rect.top + scrollY - 8),
      width: Math.min(innerWidth, rect.width + 12),
      height: rect.height + 16,
    };
  })()`);
  if (rowRect) {
    result.rowScreenshot = await screenshotClip(
      cdp,
      "exam_math_02_list_clamp_row_375.png",
      rowRect,
    );
  }
  return result;
}

async function runCheck3(cdp) {
  await prepareYearPage(cdp);
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("全选本年"))?.click()`);
  await waitFor(
    cdp,
    'document.querySelector(".exam-year-toolbar")?.innerText.includes("已选 0")',
    "year selection cleared",
  );
  await cdp.evaluate(`document.querySelector(
    '.exam-year-question[data-question-id="GS1-03-2789"] input'
  )?.click()`);
  await waitFor(
    cdp,
    'document.querySelector(".exam-year-toolbar")?.innerText.includes("已选 1")',
    "target question selected",
  );
  await cdp.evaluate(`Array.from(document.querySelectorAll(".exam-year-toolbar button"))
    .find((button) => button.textContent.includes("练习选中的 1 道"))?.click()`);
  await waitFor(
    cdp,
    'location.pathname === "/practice/GS1-03-2789"',
    "target practice question",
  );
  await waitFor(
    cdp,
    'document.querySelector(".practice-stem-content .katex")',
    "practice stem formula",
  );
  await dismissDisclaimer(cdp);
  await cdp.evaluate("document.fonts.ready.then(() => true)");
  const result = await cdp.evaluate(`(() => {
    const stem = document.querySelector(".practice-stem-content");
    const tokens = ${JSON.stringify(rawTokens)};
    const clippedAncestors = [];
    for (let node = stem; node; node = node.parentElement) {
      const clamp = getComputedStyle(node).webkitLineClamp;
      if (clamp && clamp !== "none") clippedAncestors.push({
        tag: node.tagName,
        className: String(node.className),
        lineClamp: clamp,
      });
    }
    return {
      pathname: location.pathname,
      viewportWidth: innerWidth,
      stemText: stem?.innerText.replace(/\\s+/g, " ").trim() || "",
      katexCount: stem?.querySelectorAll(".katex").length || 0,
      formulaInlineCount: stem?.querySelectorAll(".formula-inline").length || 0,
      formulaDisplayCount: stem?.querySelectorAll(".formula-display").length || 0,
      formulaFallbackCount: stem?.querySelectorAll(".formula-fallback").length || 0,
      clippedAncestors,
      horizontalOverflow: stem
        ? stem.scrollWidth - stem.clientWidth
        : null,
      rawTokenMatchesInBody: Object.fromEntries(
        tokens.map((token) => [token, document.body.innerText.includes(token)])
      ),
    };
  })()`);
  result.screenshot = await screenshot(cdp, "exam_math_03_practice_stem_375.png");
  return result;
}

async function runCheck4(cdp) {
  await prepareYearPage(cdp);
  await waitFor(
    cdp,
    'document.querySelector(".exam-year-question[data-question-id=\\"GS1-03-2789\\"] .exam-year-stem")',
    "target exam stem",
  );
  const result = await cdp.evaluate(`(() => ({
    viewportWidth: innerWidth,
    viewportHeight: innerHeight,
    devicePixelRatio,
    pageClientWidth: document.documentElement.clientWidth,
    documentOverflow: document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
    allStemCount: document.querySelectorAll(".exam-year-stem").length,
    targetRowCount: document.querySelectorAll(
      '.exam-year-question[data-question-id="GS1-03-2789"]'
    ).length,
    targetStemWidths: Array.from(document.querySelectorAll(
      '.exam-year-question[data-question-id="GS1-03-2789"] .exam-year-stem'
    )).map((stem) => ({
      clientWidth: stem.clientWidth,
      scrollWidth: stem.scrollWidth,
    })),
  }))()`);
  return result;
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
    1: "375 宽度列表公式由 Formula 正常渲染且页面无 LaTeX 源码",
    2: "长题干按 CSS 三行截断且公式保持完整",
    3: "练习页题干完整、公式正常且无截断",
    4: "375 宽度布局无横向溢出",
    5: "npm run build 通过",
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
    "# 手机端历年真题题干公式渲染修复报告\n\n" +
    `- 仓库：\`${rootDir}\`\n` +
    `- 基线 commit：\`${commit}\`\n` +
    "- 回滚 tag：`mobile-v2.3-before-exam-math-20261208`\n" +
    "- 修改：`src/pages/ExamYearPage.jsx`、`src/styles/mobile-exam-fold.css`\n" +
    "- 验证视口：375 × 1200\n\n",
    "utf8",
  );
}

function appendResult(output) {
  if (!append) return;
  initReport();
  const command = check === 5
    ? "npm.cmd run build"
    : `node scripts/verify-exam-math.mjs --check ${check} --append`;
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
  if (check === 5) {
    output = runBuildCheck();
  } else if (![1, 2, 3, 4].includes(check)) {
    throw new Error(`Unsupported check: ${check}`);
  } else {
    const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
    const preview = spawn(
      process.execPath,
      [viteBin, "preview", "--host", "127.0.0.1", "--port", String(previewPort), "--strictPort"],
      { cwd: rootDir, windowsHide: true, stdio: "ignore" },
    );
    const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-exam-math-"));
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
  console.log(JSON.stringify({ check, checkTitle: checkTitle(check), output }, null, 2));
  if (check === 5 && output.exitCode !== 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
