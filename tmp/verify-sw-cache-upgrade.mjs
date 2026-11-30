import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const chromePath = "C:/Program Files/Google/Chrome/Application/chrome.exe";
const profileDir = mkdtempSync(join(tmpdir(), "gaoshu-sw-cache-qa-"));
const v9Source = readFileSync(new URL("../public/sw.js", import.meta.url), "utf8");
const seedQuestions = readFileSync(
  new URL("../public/seed-questions.json", import.meta.url),
);
const currentSeedVersion = JSON.parse(
  readFileSync(new URL("../public/seed-version.json", import.meta.url), "utf8"),
);

const release = {
  phase: "old",
  seedVersionStatus: 200,
};
const requestLog = [];

const oldSwSource = `
const CACHE_NAME = 'gaoshu-mobile-v8';
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    await cache.addAll(['/seed-version.json', '/seed-questions.json']);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
});
self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/seed-version.json') {
    event.respondWith((async () => {
      const cached = await caches.match(event.request);
      if (cached) {
        return new Response(await cached.text(), {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'x-qa-source': 'sw-cache',
          },
        });
      }
      const response = await fetch(event.request);
      return new Response(await response.text(), {
        status: response.status,
        headers: {
          'content-type': response.headers.get('content-type') || 'application/json',
          'x-qa-source': 'network',
        },
      });
    })());
    return;
  }
  event.respondWith(fetch(event.request, { cache: 'no-store' }).catch(() => caches.match(event.request)));
});
`;

const pageScript = String.raw`
(() => {
  const sessionBoot = Number(sessionStorage.getItem('qaBootCount') || '0') + 1;
  sessionStorage.setItem('qaBootCount', String(sessionBoot));
  const controllerReloads = Number(sessionStorage.getItem('qaControllerReloads') || '0');
  let hasReloadedForControllerChange = false;

  window.__qa = {
    boot: sessionBoot,
    controllerReloads,
    version: '',
    versionStatus: 0,
    versionSource: '',
    seedFetched: false,
    updates: [],
  };

  function openAttemptsDb() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('gaoshu-qa-browser', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('attempts')) {
          db.createObjectStore('attempts', { autoIncrement: true });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function ensureAttempts() {
    const db = await openAttemptsDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('attempts', 'readwrite');
      const store = tx.objectStore('attempts');
      const countRequest = store.count();
      countRequest.onsuccess = () => {
        if (countRequest.result === 0) {
          store.add({ qid: 'qa-1', answer: 'A' });
          store.add({ qid: 'qa-2', answer: 'B' });
          store.add({ qid: 'qa-3', answer: 'C' });
        }
      };
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    });
  }

  window.__qaCountAttempts = async () => {
    const db = await openAttemptsDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction('attempts').objectStore('attempts').count();
      request.onsuccess = () => {
        db.close();
        resolve(request.result);
      };
      request.onerror = () => reject(request.error);
    });
  };

  window.__qaProbeVersion = async () => {
    const response = await fetch('/seed-version.json', { cache: 'no-store' });
    const text = await response.text();
    return {
      status: response.status,
      source: response.headers.get('x-qa-source') || 'network',
      text,
    };
  };

  window.__qaReadVersion = async () => {
    const response = await fetch('/seed-version.json', { cache: 'no-store' });
    const text = await response.text();
    const data = response.ok ? JSON.parse(text) : {};
    const version = String(data.version || '');
    const knownVersion = localStorage.getItem('qaKnownSeedVersion') || '';
    let seedFetched = false;

    if (response.ok && version && knownVersion !== version) {
      const seedResponse = await fetch('/seed-questions.json', { cache: 'no-store' });
      seedFetched = seedResponse.ok;
      await seedResponse.arrayBuffer();
      if (seedFetched) localStorage.setItem('qaKnownSeedVersion', version);
    }

    window.__qa.version = version;
    window.__qa.versionStatus = response.status;
    window.__qa.versionSource = response.headers.get('x-qa-source') || 'network';
    window.__qa.seedFetched = seedFetched;
    return JSON.parse(JSON.stringify(window.__qa));
  };

  window.__qaSwInfo = async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const response = await fetch('/sw.js', { cache: 'no-store' });
    const source = await response.text();
    return {
      controlled: Boolean(navigator.serviceWorker.controller),
      activeState: registration && registration.active ? registration.active.state : '',
      cacheName: (source.match(/CACHE_NAME = '([^']+)'/) || [])[1] || '',
      caches: await caches.keys(),
      boot: Number(sessionStorage.getItem('qaBootCount') || '0'),
      controllerReloads: Number(sessionStorage.getItem('qaControllerReloads') || '0'),
    };
  };

  function reloadForControllerChange() {
    if (hasReloadedForControllerChange) return;
    hasReloadedForControllerChange = true;
    const count = Number(sessionStorage.getItem('qaControllerReloads') || '0') + 1;
    sessionStorage.setItem('qaControllerReloads', String(count));
    window.location.reload();
  }

  navigator.serviceWorker.addEventListener('controllerchange', reloadForControllerChange);
  window.__gaoshuReloadForServiceWorkerUpdate = reloadForControllerChange;

  ensureAttempts().catch((error) => {
    window.__qaDbError = String(error);
  });

  navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' })
    .then((registration) => {
      window.__gaoshuServiceWorker = registration;
      window.__qa.updates.push({
        installing: Boolean(registration.installing),
        waiting: Boolean(registration.waiting),
        active: Boolean(registration.active),
      });
    })
    .catch((error) => {
      window.__qa.registerError = String(error);
    });

  navigator.serviceWorker.ready.then(() => {
    window.__qaReadVersion().catch((error) => {
      window.__qa.versionReadError = String(error);
    });
  });
})();
`;

const appHtml = `<!doctype html>
<html lang="zh-CN">
  <head><meta charset="utf-8"><title>SW cache QA</title></head>
  <body>
    <main id="app">SW cache upgrade QA</main>
    <script>${pageScript}</script>
  </body>
</html>`;

const server = createServer((request, response) => {
  const url = new URL(request.url, "http://127.0.0.1");

  if (url.pathname !== "/__stats") {
    requestLog.push({
      path: url.pathname,
      at: Date.now(),
      phase: release.phase,
    });
  }

  if (url.pathname === "/__stats") {
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(JSON.stringify({
      phase: release.phase,
      requestLog,
      seedQuestionRequests: requestLog.filter(
        (item) => item.path === "/seed-questions.json",
      ).length,
    }));
    return;
  }

  if (url.pathname === "/sw.js") {
    response.writeHead(200, {
      "content-type": "text/javascript; charset=utf-8",
      "cache-control": "no-store",
      "service-worker-allowed": "/",
    });
    response.end(release.phase === "old" ? oldSwSource : v9Source);
    return;
  }

  if (url.pathname === "/seed-version.json") {
    const body = release.phase === "old"
      ? JSON.stringify({ version: "1000-legacy", count: 1000 })
      : JSON.stringify(currentSeedVersion);
    response.writeHead(release.seedVersionStatus, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-qa-source": "network",
    });
    response.end(release.seedVersionStatus === 200 ? body : "temporary failure");
    return;
  }

  if (url.pathname === "/seed-questions.json") {
    response.writeHead(200, {
      "content-type": "application/json",
      "cache-control": "no-store",
    });
    response.end(seedQuestions);
    return;
  }

  if (url.pathname === "/index.html" || url.pathname === "/" || !url.pathname.includes(".")) {
    response.writeHead(200, {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    });
    response.end(appHtml);
    return;
  }

  response.writeHead(404, {
    "content-type": "text/plain",
    "cache-control": "no-store",
  });
  response.end("not found");
});

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function listen(serverInstance) {
  await new Promise((resolve, reject) => {
    serverInstance.once("error", reject);
    serverInstance.listen(0, "127.0.0.1", resolve);
  });
  return serverInstance.address().port;
}

async function waitForUrl(url, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return response;
    } catch {
      // Chrome is still starting.
    }
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(webSocketUrl) {
    this.socket = new WebSocket(webSocketUrl);
    this.nextId = 0;
    this.pending = new Map();
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.socket.onopen = resolve;
      this.socket.onerror = reject;
    });
    this.socket.onmessage = (event) => {
      const message = JSON.parse(event.data);
      if (!message.id || !this.pending.has(message.id)) return;
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error(JSON.stringify(message.error)));
      else pending.resolve(message.result);
    };
  }

  send(method, params = {}) {
    const id = ++this.nextId;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
  }

  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text || "Runtime.evaluate failed");
    }
    return result.result.value;
  }

  close() {
    this.socket.close();
  }
}

async function waitForValue(cdp, expression, predicate, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  let lastValue;
  let lastLogAt = 0;
  while (Date.now() < deadline) {
    try {
      const value = await cdp.evaluate(expression);
      if (predicate(value)) return value;
      lastValue = value;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - lastLogAt > 3000) {
      lastLogAt = Date.now();
      console.error("waiting:", expression, JSON.stringify(lastValue ?? lastError?.message));
    }
    await delay(150);
  }
  throw new Error(
    `Timed out waiting for ${expression}; last=${JSON.stringify(lastValue)}`
    + (lastError ? `; error=${lastError.message}` : ""),
  );
}

let chrome;
let cdp;
try {
  const serverPort = await listen(server);
  const debugPort = 9231;
  const appUrl = `http://127.0.0.1:${serverPort}/`;

  chrome = spawn(chromePath, [
    "--headless=new",
    "--remote-debugging-address=127.0.0.1",
    `--remote-debugging-port=${debugPort}`,
    `--user-data-dir=${profileDir}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-background-networking",
    "--window-size=390,844",
    appUrl,
  ], { stdio: "ignore" });

  await waitForUrl(`http://127.0.0.1:${debugPort}/json/version`);
  const targets = await (
    await fetch(`http://127.0.0.1:${debugPort}/json/list`)
  ).json();
  const target = targets.find(
    (item) => item.type === "page" && item.url.startsWith(appUrl),
  );
  if (!target) throw new Error("QA page target not found");

  cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.connect();
  await cdp.send("Runtime.enable");

  await waitForValue(
    cdp,
    "Boolean(navigator.serviceWorker.controller && window.__qaSwInfo)",
    Boolean,
  );
  await delay(500);

  const oldInfo = await cdp.evaluate("window.__qaSwInfo()");
  const oldVersionProbe = await cdp.evaluate("window.__qaProbeVersion()");
  const attemptsBefore = await cdp.evaluate("window.__qaCountAttempts()");

  release.phase = "new";
  await cdp.evaluate(`(() => {
    sessionStorage.setItem('qaControllerReloads', '0');
    navigator.serviceWorker.getRegistration().then((registration) => {
      if (registration) registration.update().catch((error) => {
        window.__qaUpdateError = String(error);
      });
    });
    return true;
  })()`);

  await waitForValue(
    cdp,
    "window.__qaSwInfo()",
    (value) => value?.cacheName === "gaoshu-mobile-v9" && value.controlled,
    25000,
  );
  await waitForValue(
    cdp,
    "window.__qa && window.__qa.version",
    (value) => value === currentSeedVersion.version,
    25000,
  );
  await delay(500);

  const newInfo = await cdp.evaluate("window.__qaSwInfo()");
  const newReport = await cdp.evaluate(
    "(async () => ({qa: window.__qa, attempts: await window.__qaCountAttempts()}))()",
  );
  const statsAfterFirstNewBoot = await (
    await fetch(`http://127.0.0.1:${serverPort}/__stats`)
  ).json();

  await cdp.send("Page.navigate", { url: appUrl });
  await waitForValue(
    cdp,
    "window.__qaSwInfo()",
    (value) => value?.cacheName === "gaoshu-mobile-v9" && value.controlled,
    20000,
  );
  await waitForValue(
    cdp,
    "window.__qa && window.__qa.version",
    (value) => value === currentSeedVersion.version,
    20000,
  );
  await delay(700);

  const secondBootInfo = await cdp.evaluate("window.__qaSwInfo()");
  const attemptsAfter = await cdp.evaluate("window.__qaCountAttempts()");
  const statsAfterSecondBoot = await (
    await fetch(`http://127.0.0.1:${serverPort}/__stats`)
  ).json();

  release.seedVersionStatus = 503;
  const failedVersionProbe = await cdp.evaluate("window.__qaProbeVersion()");
  release.seedVersionStatus = 200;

  const result = {
    appUrl,
    oldInstall: {
      cacheName: oldInfo.cacheName,
      caches: oldInfo.caches,
      seedVersionResponse: oldVersionProbe,
    },
    upgradedInstall: {
      cacheName: newInfo.cacheName,
      caches: newInfo.caches,
      seedVersion: newReport.qa.version,
      seedVersionSource: newReport.qa.versionSource,
      seedVersionStatus: newReport.qa.versionStatus,
      controllerReloads: newReport.qa.controllerReloads,
      bootCount: newReport.qa.boot,
    },
    repeatedStartup: {
      beforeSeedQuestionRequests: statsAfterFirstNewBoot.seedQuestionRequests,
      afterSeedQuestionRequests: statsAfterSecondBoot.seedQuestionRequests,
      noRepeatSeedDownload:
        statsAfterSecondBoot.seedQuestionRequests
          === statsAfterFirstNewBoot.seedQuestionRequests,
      bootCount: secondBootInfo.boot,
    },
    indexedDb: {
      attemptsBeforeCacheUpgrade: attemptsBefore,
      attemptsAfterCacheUpgrade: attemptsAfter,
      preserved: attemptsBefore === attemptsAfter,
    },
    failedVersionProbe,
    noStaleVersionFallback:
      failedVersionProbe.status === 503
      && failedVersionProbe.text === "temporary failure",
  };

  console.log(JSON.stringify(result, null, 2));

  const checks = [
    result.oldInstall.cacheName === "gaoshu-mobile-v8",
    result.oldInstall.seedVersionResponse.source === "sw-cache",
    result.upgradedInstall.cacheName === "gaoshu-mobile-v9",
    result.upgradedInstall.seedVersion === currentSeedVersion.version,
    result.upgradedInstall.seedVersionSource === "network",
    !result.upgradedInstall.caches.includes("gaoshu-mobile-v8"),
    result.upgradedInstall.controllerReloads === 1,
    result.repeatedStartup.noRepeatSeedDownload,
    result.indexedDb.preserved,
    result.noStaleVersionFallback,
  ];
  if (checks.some((value) => !value)) process.exitCode = 2;
} finally {
  cdp?.close();
  chrome?.kill();
  await new Promise((resolve) => server.close(resolve));
}
