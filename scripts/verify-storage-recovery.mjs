import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const artifactDir = process.env.QA_DIR || join(rootDir, ".qa", "storage-recovery");
const previewPort = Number(process.env.PREVIEW_PORT || 4198);
const appUrl = `http://127.0.0.1:${previewPort}/`;
const viteBin = join(rootDir, "node_modules", "vite", "bin", "vite.js");
const chromePath =
  process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe";

mkdirSync(artifactDir, { recursive: true });

const delay = (ms) => new Promise((resolveDelay) => setTimeout(resolveDelay, ms));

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
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const response = await fetch(url, { cache: "no-store" });
      if (response.ok) return;
    } catch {
      // Preview is still starting.
    }
    await delay(100);
  }
  throw new Error(`等待预览服务超时：${url}`);
}

async function connectCdp(port, timeoutMs = 30000) {
  let target = null;
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((response) =>
        response.json(),
      );
      target = targets.find((item) => item.type === "page");
      if (target) break;
    } catch {
      // Chrome is still opening its debugging endpoint.
    }
    await delay(80);
  }
  if (!target) throw new Error(`Chrome 调试端口 ${port} 未就绪`);

  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolveOpen, rejectOpen) => {
    socket.addEventListener("open", resolveOpen, { once: true });
    socket.addEventListener("error", rejectOpen, { once: true });
  });

  let nextId = 0;
  const pending = new Map();
  const events = new Map();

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
    const listeners = events.get(message.method);
    if (!listeners?.length) return;
    for (const listener of [...listeners]) listener(message.params);
  });

  function send(method, params = {}) {
    return new Promise((resolveSend, rejectSend) => {
      const id = ++nextId;
      pending.set(id, { resolve: resolveSend, reject: rejectSend });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }

  function on(method, listener) {
    if (!events.has(method)) events.set(method, new Set());
    events.get(method).add(listener);
    return () => events.get(method)?.delete(listener);
  }

  async function evaluate(expression) {
    const result = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ||
          result.exceptionDetails.text ||
          "Runtime.evaluate failed",
      );
    }
    return result.result.value;
  }

  async function navigate(url) {
    await send("Page.navigate", { url });
    await delay(100);
  }

  return { socket, send, on, evaluate, navigate };
}

async function waitForPage(cdp, predicate, label, timeoutMs = 45000) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    try {
      if (await cdp.evaluate(`(${predicate.toString()})(document)`)) return;
    } catch {
      // Navigation can temporarily replace the execution context.
    }
    await delay(150);
  }
  throw new Error(`等待页面状态超时：${label}`);
}

const preloadScripts = {
  "idb-open-fails": `(() => {
    IDBFactory.prototype.open = function open() {
      throw new DOMException("Internal error.", "UnknownError");
    };
  })();`,
  "local-storage-fails": `(() => {
    const getItem = Storage.prototype.getItem;
    const setItem = Storage.prototype.setItem;
    const removeItem = Storage.prototype.removeItem;
    const denied = () => {
      throw new DOMException("Storage access denied.", "SecurityError");
    };
    const isLocal = (receiver) => {
      try { return receiver === window.localStorage; } catch { return false; }
    };
    Storage.prototype.getItem = function getLocalItem(...args) {
      return isLocal(this) ? denied() : getItem.apply(this, args);
    };
    Storage.prototype.setItem = function setLocalItem(...args) {
      return isLocal(this) ? denied() : setItem.apply(this, args);
    };
    Storage.prototype.removeItem = function removeLocalItem(...args) {
      return isLocal(this) ? denied() : removeItem.apply(this, args);
    };
  })();`,
  "quota-exceeded": `(() => {
    const write = (method) => {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function takeWriteSlot(...args) {
        if (this.name === "questions") {
          throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
        }
        return original.apply(this, args);
      };
    };
    write("add");
    write("put");
  })();`,
  "temporary-outage": `(() => {
    IDBFactory.prototype.open = function open() {
      throw new DOMException("Internal error.", "UnknownError");
    };
    const originalFetch = window.fetch.bind(window);
    let seedAvailable = false;
    document.addEventListener("click", (event) => {
      if (event.target instanceof Element && event.target.closest(".wb-inline-alert button")) {
        seedAvailable = true;
      }
    }, true);
    window.fetch = function retryableFetch(input, init) {
      if (String(input).includes("seed-") && !seedAvailable) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      return originalFetch(input, init);
    };
  })();`,
};

const scenarios = [
  {
    name: "clean-browser",
    setup: "none",
    script: "",
  },
  {
    name: "idb-open-fails",
    setup: "none",
    script: preloadScripts["idb-open-fails"],
  },
  {
    name: "broken-schema",
    setup: "broken-schema",
    script: "",
  },
  {
    name: "version-conflict",
    setup: "version-conflict",
    script: "",
  },
  {
    name: "local-storage-fails",
    setup: "none",
    script: preloadScripts["local-storage-fails"],
  },
  {
    name: "quota-exceeded",
    setup: "none",
    script: preloadScripts["quota-exceeded"],
  },
  {
    name: "temporary-outage",
    setup: "none",
    script: preloadScripts["temporary-outage"],
    recoveryAction: true,
  },
];

async function prepareDatabase(cdp, setup) {
  if (setup === "none") return;
  await cdp.navigate(`${appUrl}seed-version.json`);
  await delay(250);
  await cdp.evaluate(`(async () => {
    const version = ${setup === "version-conflict" ? 5 : 1};
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("gaoshu", version);
      request.onupgradeneeded = () => {
        request.result.createObjectStore("broken", { keyPath: "id" });
      };
      request.onsuccess = () => {
        request.result.close();
        resolve();
      };
      request.onerror = () => reject(request.error);
    });
  })()`);
}

async function runScenario(preview, scenario, port) {
  const profileDir = mkdtempSync(join(tmpdir(), `gaoshu-${scenario.name}-`));
  const chrome = spawn(
    chromePath,
    [
      "--headless=new",
      "--disable-gpu",
      "--no-first-run",
      "--no-default-browser-check",
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profileDir}`,
      "--window-size=390,844",
      "about:blank",
    ],
    { stdio: "ignore", windowsHide: true },
  );

  let cdp;
  const errors = [];
  try {
    cdp = await connectCdp(port);
    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Log.enable");
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    cdp.on("Runtime.exceptionThrown", (event) => {
      errors.push(
        event.exceptionDetails?.exception?.description ||
          event.exceptionDetails?.text ||
          "Uncaught exception",
      );
    });
    cdp.on("Runtime.consoleAPICalled", (event) => {
      if (event.type !== "error") return;
      errors.push(event.args.map((arg) => arg.value || arg.description || "").join(" "));
    });
    cdp.on("Log.entryAdded", (event) => {
      if (event.entry?.level === "error") errors.push(event.entry.text);
    });

    await prepareDatabase(cdp, scenario.setup);
    if (scenario.script) {
      await cdp.send("Page.addScriptToEvaluateOnNewDocument", {
        source: scenario.script,
      });
    }

    await cdp.navigate(`${appUrl}home`);
    const homeSettledAt = Date.now();
    while (Date.now() - homeSettledAt < 15000) {
      const state = await cdp.evaluate(`(() => {
        const text = (document.body?.innerText || "").replace(/,/g, "");
        return {
          alert: Boolean(document.querySelector(".wb-inline-alert")),
          empty: text.trim().length < 20,
          ready: text.includes("5657"),
        };
      })()`).catch(() => ({ alert: false, empty: false, ready: false }));
      if (state.alert || state.empty || state.ready) break;
      await delay(150);
    }
    await delay(300);

    let home = await cdp.evaluate(`(() => ({
      title: document.querySelector("h1")?.innerText || "",
      alerts: [...document.querySelectorAll('[role="alert"], .wb-inline-alert')]
        .map((node) => node.innerText.trim())
        .filter(Boolean),
      has5657: (document.body?.innerText || "").replace(/,/g, "").includes("5657"),
      retryButton: document.querySelector(".wb-inline-alert button")?.innerText.trim() || "",
    }))()`);
    const initialHome = home;
    let recoveryAction = null;
    if (scenario.recoveryAction) {
      const clicked = await cdp.evaluate(`(() => {
        const button = document.querySelector(".wb-inline-alert button");
        if (!button) return false;
        button.click();
        return true;
      })()`);
      await waitForPage(
        cdp,
        (document) => !document.querySelector(".wb-inline-alert"),
        "重新载入",
        45000,
      );
      recoveryAction = { clicked, recovered: true };
      home = await cdp.evaluate(`(() => ({
        title: document.querySelector("h1")?.innerText || "",
        alerts: [...document.querySelectorAll('[role="alert"], .wb-inline-alert')]
          .map((node) => node.innerText.trim())
          .filter(Boolean),
        has5657: (document.body?.innerText || "").replace(/,/g, "").includes("5657"),
        retryButton: "",
      }))()`);
    }

    if (scenario.recoveryAction) {
      await cdp.evaluate(`(() => {
        const link = [...document.querySelectorAll('a[href="/bank"]')][0];
        if (!link) return false;
        link.click();
        return true;
      })()`);
    } else {
      await cdp.navigate(`${appUrl}bank`);
    }
    await waitForPage(
      cdp,
      (document) => Boolean(document.querySelector(".qcard")),
      "题库加载",
    );
    await delay(700);

    const bankBeforeOpen = await cdp.evaluate(`(() => ({
      summary: (document.body?.innerText || "").replace(/\\s+/g, " ").slice(0, 180),
      alerts: [...document.querySelectorAll('[role="alert"]')]
        .map((node) => node.innerText.trim())
        .filter(Boolean),
      cardCount: document.querySelectorAll(".qcard").length,
      has5657: (document.body?.innerText || "").replace(/,/g, "").includes("5657"),
      pendingZero: (document.body?.innerText || "").includes("待修 0"),
      triggerCount: document.querySelectorAll(".qcard-open").length,
    }))()`);
    let cleanDatabase = null;
    if (scenario.name === "clean-browser") {
      cleanDatabase = await cdp.evaluate(`(async () => {
        const database = await new Promise((resolve, reject) => {
          const request = indexedDB.open("gaoshu", 1);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        const transaction = database.transaction("questions", "readonly");
        const count = await new Promise((resolve, reject) => {
          const request = transaction.objectStore("questions").count();
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        });
        database.close();
        return count;
      })()`);
    }

    let opened = false;
    let answered = false;
    if (bankBeforeOpen.triggerCount > 0) {
      const practiceCheck = await cdp.evaluate(`(async () => {
        const trigger = document.querySelector(".qcard-open");
        trigger.click();
        await new Promise((resolveWait) => setTimeout(resolveWait, 700));
        const opened =
          location.pathname.startsWith("/practice/") &&
          (document.body?.innerText || "").length > 80;
        let answered = false;
        const option = document.querySelector(".option:not([disabled])");
        const rightButton = [...document.querySelectorAll("button")]
          .find((button) => button.innerText.trim() === "做对了");
        if (option) {
          option.click();
          await new Promise((resolveWait) => setTimeout(resolveWait, 200));
          answered = option.getAttribute("aria-pressed") === "true";
        } else if (rightButton) {
          rightButton.click();
          await new Promise((resolveWait) => setTimeout(resolveWait, 200));
          answered = /已判定：做对了|已记录：做对了/.test(
            document.body?.innerText || "",
          );
        }
        return { opened, answered };
      })()`);
      opened = practiceCheck.opened;
      answered = practiceCheck.answered;
    }

    let practiceListSaved = null;
    if (scenario.name === "clean-browser") {
      practiceListSaved = await cdp.evaluate(`(() => {
        try {
          const saved = JSON.parse(localStorage.getItem("gs_practice") || "null");
          return Array.isArray(saved?.ids) ? saved.ids.length : 0;
        } catch {
          return 0;
        }
      })()`);
    }

    let normalFlows = null;
    if (scenario.name === "clean-browser") {
      await cdp.navigate(`${appUrl}bank?level_min=5`);
      await waitForPage(
        cdp,
        (document) =>
          document.querySelectorAll(".qcard").length > 0 &&
          (document.body?.innerText || "").replace(/,/g, "").includes("383"),
        "难度筛选",
      );
      const filtered = await cdp.evaluate(`(() => ({
        has383: (document.body?.innerText || "").replace(/,/g, "").includes("383"),
        cards: document.querySelectorAll(".qcard").length,
        alerts: [...document.querySelectorAll('[role="alert"]')]
          .map((node) => node.innerText.trim())
          .filter(Boolean),
      }))()`);

      await cdp.navigate(`${appUrl}login`);
      await waitForPage(
        cdp,
        (document) => Boolean(document.querySelector(".login-card")),
        "注册页",
      );
      const registered = await cdp.evaluate(`(async () => {
        const registerTab = [...document.querySelectorAll(".login-mode-tabs button")]
          .find((button) => button.innerText.trim() === "注册");
        registerTab?.click();
        await new Promise((resolveWait) => setTimeout(resolveWait, 80));
        const setValue = (input, value) => {
          const setter = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value",
          ).set;
          setter.call(input, value);
          input.dispatchEvent(new Event("input", { bubbles: true }));
        };
        setValue(document.querySelector("#n"), "网页存储验收");
        setValue(document.querySelector("#p"), "storage123");
        document.querySelector(".login-form button[type=submit]").click();
        return true;
      })()`);
      await waitForPage(
        cdp,
        (document) =>
          location.pathname === "/home" &&
          Boolean(localStorage.getItem("gs_user")),
        "注册并登录",
      );

      await cdp.navigate(`${appUrl}me`);
      await waitForPage(
        cdp,
        (document) => Boolean(document.querySelector(".profile-page")),
        "学习档案",
      );
      const profile = await cdp.evaluate(`(() => ({
        loaded: Boolean(document.querySelector(".profile-page")),
        registered: ${registered},
        alerts: [...document.querySelectorAll('[role="alert"]')]
          .map((node) => node.innerText.trim())
          .filter(Boolean),
      }))()`);
      normalFlows = { filtered, profile };
    }

    const result = {
      name: scenario.name,
      home,
      bank: bankBeforeOpen,
      opened,
      answered,
      ...(scenario.recoveryAction ? { initialHome } : {}),
      ...(recoveryAction ? { recoveryAction } : {}),
      ...(cleanDatabase !== null ? { persistedQuestionCount: cleanDatabase } : {}),
      ...(practiceListSaved !== null ? { practiceListSaved } : {}),
      ...(normalFlows ? { normalFlows } : {}),
      errors,
      pass:
        errors.length === 0 &&
        !home.alerts.some((message) =>
          /Internal error|QuotaExceededError|DOMException|SecurityError/i.test(message),
        ) &&
        (!scenario.recoveryAction ||
          /[\u3400-\u9fff]/.test(initialHome.alerts.join(" ")) &&
          recoveryAction?.clicked &&
          recoveryAction?.recovered &&
          home.alerts.length === 0) &&
        bankBeforeOpen.has5657 &&
        bankBeforeOpen.pendingZero &&
        bankBeforeOpen.cardCount > 0 &&
        (cleanDatabase === null || cleanDatabase === 5657) &&
        (practiceListSaved === null || practiceListSaved === 20) &&
        opened &&
        answered &&
        (!normalFlows ||
          (normalFlows.filtered.has383 &&
            normalFlows.filtered.cards > 0 &&
            normalFlows.profile.registered &&
            normalFlows.profile.loaded)),
    };
    console.log(JSON.stringify(result, null, 2));
    return result;
  } catch (error) {
    let page = null;
    try {
      page = await cdp?.evaluate(`(() => ({
        title: document.querySelector("h1")?.innerText || "",
        body: (document.body?.innerText || "").replace(/\\s+/g, " ").slice(0, 700),
      }))()`);
    } catch {
      // The page may already be gone.
    }
    const result = {
      name: scenario.name,
      thrown: String(error?.stack || error),
      page,
      errors,
      pass: false,
    };
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    cdp?.socket.close();
    stopProcess(chrome);
    await delay(150);
    try {
      const resolvedProfile = resolve(profileDir);
      const tempRoot = `${resolve(tmpdir())}${sep}`;
      if (
        resolvedProfile.startsWith(tempRoot) &&
        basename(resolvedProfile).startsWith(`gaoshu-${scenario.name}-`)
      ) {
        rmSync(resolvedProfile, { recursive: true, force: true });
      }
    } catch {
      // Chrome may retain a short-lived lock on Windows after termination.
    }
  }
}

let preview = null;
try {
  await waitForHttp(appUrl, 500).catch(() => {});
  if (!(await fetch(appUrl).then((response) => response.ok).catch(() => false))) {
    preview = spawn(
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
      {
        cwd: rootDir,
        stdio: "ignore",
        windowsHide: true,
      },
    );
    await waitForHttp(appUrl);
  }

  const results = [];
  const requested = String(
    process.argv.slice(2).join(",") || process.env.QA_SCENARIOS || "",
  )
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const selectedScenarios = requested.length
    ? scenarios.filter((scenario) => requested.includes(scenario.name))
    : scenarios;
  if (!selectedScenarios.length) {
    throw new Error(`没有匹配的验收场景：${requested.join("、")}`);
  }
  for (let index = 0; index < selectedScenarios.length; index += 1) {
    results.push(await runScenario(preview, selectedScenarios[index], 9400 + index));
  }

  const passed = results.filter((result) => result.pass).length;
  console.log(
    `\n存储恢复验收：${passed}/${results.length} 通过；失败：${
      results
        .filter((result) => !result.pass)
        .map((result) => result.name)
        .join("、") || "无"
    }`,
  );
  process.exitCode = passed === results.length ? 0 : 1;
} finally {
  stopProcess(preview);
}
