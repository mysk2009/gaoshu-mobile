import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";

const swPath = resolve("public/sw.js");
const source = readFileSync(swPath, "utf8");
const handlers = new Map();
const deletedCaches = [];
const cacheNames = [
  "gaoshu-mobile-v5",
  "gaoshu-mobile-v6",
  "gaoshu-mobile-v7",
  "unrelated-app-v1",
];
let cacheMatchCalls = 0;
let networkFetchCalls = 0;

class TestRequest {
  constructor(input, init = {}) {
    this.url = typeof input === "string" ? input : input.url;
    this.method = init.method || input.method || "GET";
    this.mode = init.mode || input.mode || "no-cors";
  }
}

const cache = {
  async put() {},
  async add() {},
};
const swLocation = new URL("https://example.test/sw.js");

const context = {
  URL,
  Promise,
  console,
  setTimeout,
  clearTimeout,
  Request: TestRequest,
  Response: {
    error() {
      return { type: "error", status: 0 };
    },
  },
  fetch: async () => {
    networkFetchCalls += 1;
    throw new Error("offline");
  },
  caches: {
    async keys() {
      return [...cacheNames];
    },
    async delete(name) {
      deletedCaches.push(name);
      return true;
    },
    async open() {
      return cache;
    },
    async match() {
      cacheMatchCalls += 1;
      return { type: "old-html", stale: true };
    },
  },
  self: {
    location: swLocation,
    clients: { async claim() {} },
    async skipWaiting() {},
    addEventListener(type, handler) {
      handlers.set(type, handler);
    },
  },
};

vm.runInNewContext(source, context, { filename: swPath });

let activation;
handlers.get("activate")({
  waitUntil(promise) {
    activation = promise;
  },
});
await activation;

let htmlResponse;
handlers.get("fetch")({
  request: new TestRequest("https://example.test/me", { mode: "navigate" }),
  respondWith(promise) {
    htmlResponse = promise;
  },
});
const htmlResult = await htmlResponse;

const result = {
  cacheNameV7: /const CACHE_NAME = 'gaoshu-mobile-v7'/.test(source),
  oldCachesDeleted: deletedCaches.length,
  deletedCaches,
  currentCachePreserved: cacheNames.includes("gaoshu-mobile-v7")
    && !deletedCaches.includes("gaoshu-mobile-v7"),
  unrelatedCachePreserved: !deletedCaches.includes("unrelated-app-v1"),
  htmlNetworkAttempts: networkFetchCalls,
  htmlCacheFallbackCalls: cacheMatchCalls,
  htmlFailureType: htmlResult?.type,
};

console.log(JSON.stringify(result, null, 2));

if (
  !result.cacheNameV7
  || result.oldCachesDeleted !== 2
  || !result.currentCachePreserved
  || !result.unrelatedCachePreserved
  || result.htmlNetworkAttempts !== 1
  || result.htmlCacheFallbackCalls !== 0
  || result.htmlFailureType !== "error"
) {
  process.exitCode = 2;
}
