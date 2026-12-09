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
const outputDir = resolve(process.env.QA_DIR || join(rootDir, ".qa", "mastery-name"));
const shotName = process.env.QA_SHOT || "mastery-name-375.png";
const viewportWidth = Number(process.env.QA_WIDTH || 375);
const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const port = Number(process.env.QA_PORT || 4188);
const baseUrl = `http://127.0.0.1:${port}`;
const wait = (ms) => new Promise((done) => setTimeout(done, ms));
const knowledgeNames = Object.keys(
  JSON.parse(readFileSync(join(rootDir, "src", "data", "knowledgePoints.json"), "utf8")),
).sort((left, right) => right.length - left.length).slice(0, 5);
const masteryRecords = knowledgeNames.map((kp, index) => ({
  kp,
  value: 0.2 + index * 0.1,
  updatedAt: new Date().toISOString(),
}));

mkdirSync(outputDir, { recursive: true });

async function waitForHttp(url, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {}
    await wait(120);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function waitForFile(path, timeoutMs = 20000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (existsSync(path)) return;
    await wait(80);
  }
  throw new Error(`Timed out waiting for ${path}`);
}

function stopProcess(child) {
  if (!child?.pid) return;
  spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
    windowsHide: true,
    stdio: "ignore",
  });
}

async function connectCdp(debugPort) {
  let target;
  for (let index = 0; index < 200; index += 1) {
    const targets = await fetch(`http://127.0.0.1:${debugPort}/json/list`).then(
      (response) => response.json(),
    );
    target = targets.find((item) => item.type === "page");
    if (target) break;
    await wait(100);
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

  const send = (method, params = {}) =>
    new Promise((resolveSend, rejectSend) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolveSend, reject: rejectSend });
      socket.send(JSON.stringify({ id, method, params }));
    });

  const waitForEvent = (method, timeoutMs = 15000) =>
    new Promise((resolveEvent, rejectEvent) => {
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

  return { send, evaluate, waitForEvent };
}

async function waitFor(cdp, expression, label, timeoutMs = 120000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    if (await cdp.evaluate(`Boolean(${expression})`)) return;
    await wait(120);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const preview = spawn(
  process.execPath,
  [
    join(rootDir, "node_modules", "vite", "bin", "vite.js"),
    "--host",
    "127.0.0.1",
    "--port",
    String(port),
    "--strictPort",
  ],
  { cwd: rootDir, windowsHide: true, stdio: "ignore" },
);
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-mastery-name-"));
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
    baseUrl,
  ],
  { windowsHide: true, stdio: "ignore" },
);

let cdp;
try {
  await waitForHttp(baseUrl);
  const activePortFile = join(profileDir, "DevToolsActivePort");
  await waitForFile(activePortFile);
  const debugPort = readFileSync(activePortFile, "utf8").split(/\r?\n/)[0];
  cdp = await connectCdp(debugPort);
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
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
    width: viewportWidth,
    height: 980,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      try {
        localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
        localStorage.setItem("gs_user", JSON.stringify({
          user_id: "local-student-qa",
          nickname: "学生小林",
          role: "student",
          class_code: "QA01"
        }));
      } catch {}
    })();`,
  });

  const loaded = cdp.waitForEvent("Page.loadEventFired");
  await cdp.send("Page.navigate", { url: `${baseUrl}/me?qa=${Date.now()}` });
  await loaded;
  await waitFor(cdp, `document.querySelector("main")`, "app shell");
  await wait(1200);
  console.error(
    JSON.stringify(
      await cdp.evaluate(`(async () => {
        const db = await new Promise((resolveOpen, rejectOpen) => {
          const request = indexedDB.open("gaoshu");
          request.onsuccess = () => resolveOpen(request.result);
          request.onerror = () => rejectOpen(request.error);
        });
        const count = await new Promise((resolveCount) => {
          const request = db.transaction("questions", "readonly")
            .objectStore("questions").count();
          request.onsuccess = () => resolveCount(request.result);
          request.onerror = () => resolveCount(-1);
        });
        db.close();
        return {
          href: location.href,
          title: document.title,
          body: document.body.innerText.slice(0, 300),
          storedUser: localStorage.getItem("gs_user"),
          rows: document.querySelectorAll(".mastery-row").length,
          indexedQuestions: count
        };
      })()`),
    ),
  );
  console.error(
    JSON.stringify(
      await cdp.evaluate(`(async () => {
        const timeout = new Promise((resolveTimeout) =>
          setTimeout(() => resolveTimeout({ timedOut: true }), 12000));
        try {
          const result = await Promise.race([
            import("/src/lib/api.js").then((module) =>
              module.profile("local-student-qa").then((profile) => ({
                ok: true,
                topics: profile.topics.length
              }))
            ),
            timeout
          ]);
          return result;
        } catch (error) {
          return { ok: false, error: String(error?.stack || error) };
        }
      })()`),
    ),
  );
  await cdp.evaluate(`(async () => {
    const records = ${JSON.stringify(masteryRecords)};
    const db = await new Promise((resolveOpen, rejectOpen) => {
      const request = indexedDB.open("gaoshu");
      request.onsuccess = () => resolveOpen(request.result);
      request.onerror = () => rejectOpen(request.error);
    });
    const transaction = db.transaction("mastery", "readwrite");
    const store = transaction.objectStore("mastery");
    for (const record of records) store.put(record);
    await new Promise((resolveDone, rejectDone) => {
      transaction.oncomplete = resolveDone;
      transaction.onerror = () => rejectDone(transaction.error);
    });
    db.close();
  })()`);
  const reloaded = cdp.waitForEvent("Page.loadEventFired");
  await cdp.send("Page.reload", { ignoreCache: false });
  await reloaded;
  await waitFor(cdp, `document.querySelector(".mastery-name")`, "mastery rows");
  await wait(800);

  const result = await cdp.evaluate(`(() => {
    const nodes = [...document.querySelectorAll(".mastery-name")];
    const target = nodes.sort((a, b) => b.textContent.length - a.textContent.length)[0];
    const style = getComputedStyle(target);
    const rect = target.getBoundingClientRect();
    return {
      viewportWidth: window.innerWidth,
      text: target.textContent.replace(/\\s+/g, " ").trim(),
      textLength: target.textContent.trim().length,
      scrollWidth: target.scrollWidth,
      clientWidth: target.clientWidth,
      offsetHeight: target.offsetHeight,
      width: Math.round(rect.width * 100) / 100,
      height: Math.round(rect.height * 100) / 100,
      whiteSpace: style.whiteSpace,
      textOverflow: style.textOverflow,
      overflow: style.overflow,
      overflowWrap: style.overflowWrap,
      rowCount: nodes.length,
      fits: target.scrollWidth <= target.clientWidth
    };
  })()`);
  await cdp.evaluate(`(() => {
    const target = document.querySelector(".mastery-name");
    target.scrollIntoView({ block: "center" });
  })()`);
  await wait(200);
  const shot = await cdp.send("Page.captureScreenshot", {
    format: "png",
    captureBeyondViewport: false,
    fromSurface: true,
  });
  writeFileSync(join(outputDir, shotName), Buffer.from(shot.data, "base64"));
  writeFileSync(
    join(outputDir, shotName.replace(/\.png$/, ".json")),
    JSON.stringify(result, null, 2) + "\n",
  );
  console.log(JSON.stringify(result));
} finally {
  try {
    cdp?.send("Browser.close");
  } catch {}
  stopProcess(chrome);
  stopProcess(preview);
  const resolved = resolve(profileDir);
  if (resolved.startsWith(resolve(tmpdir())) && resolved.includes("gaoshu-mastery-name-")) {
    rmSync(resolved, { recursive: true, force: true });
  }
}
