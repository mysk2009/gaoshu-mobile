import fs from "node:fs";
import path from "node:path";

const cdpBase = "http://127.0.0.1:9333";
const appBase = "http://127.0.0.1:4173";
const artifactDir = path.resolve("tmp/mobile-images-qa-20261203");
fs.mkdirSync(artifactDir, { recursive: true });

const targets = await fetch(`${cdpBase}/json/list`).then((response) => response.json());
const target = targets.find((item) => item.type === "page");
if (!target) throw new Error("No Chrome page target");

const socket = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve, { once: true });
  socket.addEventListener("error", reject, { once: true });
});

let nextId = 0;
const pending = new Map();
socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data);
  if (!message.id || !pending.has(message.id)) return;
  const waiter = pending.get(message.id);
  pending.delete(message.id);
  if (message.error) waiter.reject(new Error(JSON.stringify(message.error)));
  else waiter.resolve(message.result);
});

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params }));
  });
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
      result.exceptionDetails.exception?.description || result.exceptionDetails.text,
    );
  }
  return result.result.value;
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(expression, label, timeout = 30000) {
  const started = Date.now();
  let lastError = "";
  while (Date.now() - started < timeout) {
    try {
      const value = await evaluate(`Boolean(${expression})`);
      if (value) return value;
    } catch (error) {
      lastError = error.message;
    }
    await delay(100);
  }
  throw new Error(`等待超时：${label}${lastError ? ` (${lastError})` : ""}`);
}

async function setViewport(width, height) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await delay(250);
}

async function navigate(pathname, readyExpression) {
  await send("Page.navigate", { url: `${appBase}${pathname}` });
  await delay(350);
  await waitFor(`document.readyState === "complete" && ${readyExpression}`, pathname);
}

async function screenshot(name) {
  await waitFor(
    "!document.getElementById('boot-splash')",
    "启动画面退场",
  ).catch(() => {});
  await delay(250);
  const result = await send("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const file = path.join(artifactDir, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(result.data, "base64"));
  return path.relative(process.cwd(), file);
}

await send("Page.enable");
await send("Runtime.enable");
await send("Network.enable");
await setViewport(390, 844);

const report = {
  chrome: "Chrome/158.0.8127.37",
  viewport390: "390x844",
  viewport320: "320x568",
  artifacts: {},
};

await navigate("/bank", "document.querySelectorAll('.qcard').length > 0");
report.account = await evaluate(`(async () => {
  const api = await import("/src/lib/api.js");
  const store = await import("/src/lib/store.js");
  let result;
  try {
    result = await api.register("配图验收用户", "123456");
  } catch {
    result = await api.login("配图验收用户", "123456");
  }
  await api.unhideQuestion("GS1-03-3956", result.user_id);
  store.setUser({
    user_id: result.user_id,
    nickname: result.nickname,
    role: result.role,
    token: result.token,
  });
  localStorage.setItem("gs_disclaimer_ok", new Date().toISOString());
  return { user_id: result.user_id, nickname: result.nickname, role: result.role };
})()`);
await navigate("/bank", "document.querySelectorAll('.qcard').length > 0");

report.database = await evaluate(`(async () => {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("gaoshu");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const tx = db.transaction(["questions", "meta"], "readonly");
  const questions = await new Promise((resolve, reject) => {
    const request = tx.objectStore("questions").getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const version = await new Promise((resolve, reject) => {
    const request = tx.objectStore("meta").get("seedVersion");
    request.onsuccess = () => resolve(request.result?.value ?? null);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return {
    count: questions.length,
    withImages: questions.filter((q) => Array.isArray(q.images) && q.images.length > 0).length,
    version,
  };
})()`);

const practicePath = "/practice/GS1-03-3956";
await navigate(
  practicePath,
  "document.querySelector('.practice-question-page') && document.querySelector('.question-images img')",
);
await waitFor(
  "document.querySelector('.question-images img')?.complete && document.querySelector('.question-images img')?.naturalWidth > 0",
  "做题页配图加载",
);
report.practice390 = await evaluate(`(async () => {
  const image = document.querySelector(".question-images img");
  const response = await fetch(image.currentSrc || image.src);
  const bytes = await response.arrayBuffer();
  const rect = image.getBoundingClientRect();
  return {
    questionId: "GS1-03-3956",
    titleHasStem: document.body.innerText.includes("某车间靠墙壁"),
    src: image.getAttribute("src"),
    absoluteSrc: image.src,
    complete: image.complete,
    naturalWidth: image.naturalWidth,
    naturalHeight: image.naturalHeight,
    renderedWidth: Math.round(rect.width),
    renderedHeight: Math.round(rect.height),
    httpStatus: response.status,
    contentType: response.headers.get("content-type"),
    fetchedBytes: bytes.byteLength,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
report.artifacts.practice390 = await screenshot("practice-390x844");

await evaluate("document.querySelector('.question-image-button').click()");
await waitFor(
  "document.querySelector('.question-image-modal .question-image-full')",
  "放大弹层",
);
await waitFor(
  "document.querySelector('.question-image-modal .question-image-full')?.naturalWidth > 0",
  "放大图加载",
);
report.zoom = await evaluate(`(() => {
  const image = document.querySelector(".question-image-modal .question-image-full");
  const rect = image.getBoundingClientRect();
  return {
    naturalWidth: image.naturalWidth,
    renderedWidth: Math.round(rect.width),
    left: Math.round(rect.left),
    right: Math.round(rect.right),
    viewportWidth: innerWidth,
  };
})()`);
report.artifacts.zoom = await screenshot("practice-zoom-390x844");
await evaluate("document.querySelector('.question-image-modal .modal-close').click()");
await delay(200);

const imageQuery = encodeURIComponent("某车间靠墙壁");
await navigate(`/bank?q=${imageQuery}`, "document.querySelectorAll('.qcard').length === 1");
await waitFor(
  "document.querySelector('.qcard .question-images img')?.complete && document.querySelector('.qcard .question-images img')?.naturalWidth > 0",
  "题库缩略图加载",
);
report.bank390 = await evaluate(`(() => {
  const card = document.querySelector(".qcard");
  const images = card.querySelector(".question-images");
  const image = images.querySelector("img");
  return {
    cardCount: document.querySelectorAll(".qcard").length,
    cardCode: card.querySelector(".qcard-code")?.innerText,
    hasCompactClass: images.classList.contains("is-compact"),
    src: image.getAttribute("src"),
    naturalWidth: image.naturalWidth,
    naturalHeight: image.naturalHeight,
    cardScrollWidth: card.scrollWidth,
    cardClientWidth: card.clientWidth,
    cardOverflow: card.scrollWidth > card.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
await evaluate("document.querySelector('.qcard').scrollIntoView({ block: 'center' })");
await delay(250);
report.artifacts.bank390 = await screenshot("bank-thumbnail-390x844");

await navigate("/practice/GS1-03-4729", "document.querySelector('.practice-question-page')");
report.noImage = await evaluate(`(() => {
  const stem = document.querySelector(".stem-block");
  const next = stem.nextElementSibling;
  return {
    questionId: "GS1-03-4729",
    hasStem: document.body.innerText.includes("证明至少存在一点"),
    questionImageContainers: document.querySelectorAll(".question-images").length,
    imageErrorMessages: document.querySelectorAll(".question-image-error").length,
    bodyContainsErrorText: document.body.innerText.includes("配图加载失败"),
    questionImageElements: document.querySelectorAll('img[src*="/images/"]').length,
    nextElementAfterStem: next ? next.tagName + "." + next.className : null,
    stemToNextGap: next
      ? Math.round(next.getBoundingClientRect().top - stem.getBoundingClientRect().bottom)
      : null,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
await evaluate("document.querySelector('.stem-block').scrollIntoView({ block: 'start' })");
await delay(250);
report.artifacts.noImage390 = await screenshot("no-image-390x844");

await navigate(`/bank?q=${imageQuery}`, "document.querySelectorAll('.qcard').length === 1");
await waitFor(
  "document.querySelector('.qcard .question-images img')?.naturalWidth > 0",
  "折叠前缩略图加载",
);
const hideResult = await evaluate(`(() => {
  const card = document.querySelector(".qcard");
  const button = [...card.querySelectorAll("button")]
    .find((item) => item.textContent.trim() === "折叠");
  if (!button) return { clicked: false, reason: "no hide button" };
  button.click();
  return { clicked: true };
})()`);
if (!hideResult.clicked) throw new Error(`折叠按钮不可用：${hideResult.reason}`);
await waitFor("document.querySelectorAll('.qcard').length === 0", "折叠后卡片移除");
await navigate("/settings", "document.querySelector('.settings-hidden-item')");
await waitFor(
  "document.querySelector('.settings-hidden-item .question-images img')?.complete && document.querySelector('.settings-hidden-item .question-images img')?.naturalWidth > 0",
  "折叠题缩略图加载",
);
report.hidden390 = await evaluate(`(() => {
  const item = document.querySelector(".settings-hidden-item");
  const image = item.querySelector(".question-images img");
  item.scrollIntoView({ block: "center" });
  return {
    hiddenItemCount: document.querySelectorAll(".settings-hidden-item").length,
    itemText: item.innerText.slice(0, 300),
    src: image.getAttribute("src"),
    naturalWidth: image.naturalWidth,
    naturalHeight: image.naturalHeight,
    hasCompactClass: item.querySelector(".question-images").classList.contains("is-compact"),
  };
})()`);
await delay(300);
report.artifacts.hidden390 = await screenshot("settings-hidden-390x844");

await setViewport(320, 568);
await navigate(
  practicePath,
  "document.querySelector('.practice-question-page') && document.querySelector('.question-images img')",
);
await waitFor(
  "document.querySelector('.question-images img')?.complete && document.querySelector('.question-images img')?.naturalWidth > 0",
  "320px 做题页配图加载",
);
report.practice320 = await evaluate(`(() => {
  const image = document.querySelector(".question-images img");
  const container = document.querySelector(".question-images");
  const rect = image.getBoundingClientRect();
  return {
    imageNaturalWidth: image.naturalWidth,
    imageRenderedWidth: Math.round(rect.width),
    imageLeft: Math.round(rect.left),
    imageRight: Math.round(rect.right),
    containerScrollWidth: container.scrollWidth,
    containerClientWidth: container.clientWidth,
    containerOverflow: container.scrollWidth > container.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
report.artifacts.practice320 = await screenshot("practice-320x568");

await navigate(
  "/practice/GS1-01-8273",
  "document.querySelector('.practice-question-page') && document.querySelectorAll('.question-images img').length === 3",
);
await waitFor(
  "[...document.querySelectorAll('.question-images img')].every((image) => image.complete && image.naturalWidth > 0)",
  "320px 多图题目加载",
);
report.multiImage320 = await evaluate(`(() => {
  const container = document.querySelector(".question-images");
  const images = [...container.querySelectorAll("img")];
  return {
    questionId: "GS1-01-8273",
    imageCount: images.length,
    images: images.map((image) => {
      const rect = image.getBoundingClientRect();
      return {
        src: image.getAttribute("src"),
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        renderedWidth: Math.round(rect.width),
        renderedHeight: Math.round(rect.height),
        left: Math.round(rect.left),
        right: Math.round(rect.right),
      };
    }),
    containerScrollWidth: container.scrollWidth,
    containerClientWidth: container.clientWidth,
    containerOverflow: container.scrollWidth > container.clientWidth,
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
report.artifacts.multiImage320 = await screenshot("practice-multi-320x568");

const imageQuery320 = encodeURIComponent("哪一个积分值为负");
await navigate(`/bank?q=${imageQuery320}`, "document.querySelectorAll('.qcard').length === 1");
await waitFor(
  "document.querySelector('.qcard .question-images img')?.naturalWidth > 0",
  "320px 题库缩略图加载",
);
report.bank320 = await evaluate(`(() => {
  const card = document.querySelector(".qcard");
  const image = card.querySelector(".question-images img");
  return {
    cardScrollWidth: card.scrollWidth,
    cardClientWidth: card.clientWidth,
    cardOverflow: card.scrollWidth > card.clientWidth,
    imageRenderedWidth: Math.round(image.getBoundingClientRect().width),
    documentScrollWidth: document.documentElement.scrollWidth,
    documentClientWidth: document.documentElement.clientWidth,
    horizontalOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
  };
})()`);
await evaluate("document.querySelector('.qcard').scrollIntoView({ block: 'center' })");
await delay(250);
report.artifacts.bank320 = await screenshot("bank-thumbnail-320x568");

await setViewport(390, 844);
await send("Network.setBlockedURLs", { urls: ["*zs6_q13_fig1.png*"] });
await navigate("/practice/GS1-00-0336", "document.querySelector('.practice-question-page')");
await waitFor("document.querySelector('.question-image-error')", "配图失败降级");
report.imageFailure = await evaluate(`(() => ({
  questionId: "GS1-00-0336",
  errorTexts: [...document.querySelectorAll(".question-image-error")]
    .map((item) => item.textContent.trim()),
  imageElementsInsideQuestionImages: document.querySelectorAll(".question-images img").length,
}))()`);
await evaluate("document.querySelector('.question-image-error').scrollIntoView({ block: 'center' })");
await delay(250);
report.artifacts.imageFailure = await screenshot("image-failure-390x844");
await send("Network.setBlockedURLs", { urls: [] });

fs.writeFileSync(
  path.join(artifactDir, "report.json"),
  JSON.stringify(report, null, 2),
);
console.log(JSON.stringify(report, null, 2));
socket.close();
