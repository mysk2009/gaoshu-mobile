import { prepareImageForImport } from "./imageImport";

export const CUSTOM_BACKGROUND_KEY = "gaoshu-mobile-ui.custom-backgrounds.v1";
export const CUSTOM_BACKGROUND_EVENT = "gaoshu-mobile-background-change";
export const CUSTOM_BACKGROUND_DB_NAME = "gaoshu-mobile-ui";
export const CUSTOM_BACKGROUND_STORE = "backgrounds";
export const MAX_CUSTOM_BACKGROUNDS = 40;
export const MAX_CUSTOM_BACKGROUND_TOTAL_BYTES = 200 * 1024 * 1024;
export const MAX_CUSTOM_BACKGROUND_BYTES = 350 * 1024;
export const MAX_CUSTOM_BACKGROUND_SIDE = 1600;
export const CUSTOM_BACKGROUND_FULL_MESSAGE = "最多 40 张";
export const CUSTOM_BACKGROUND_TOTAL_LIMIT_MESSAGE = "图片太多，请删几张";

const DB_VERSION = 1;
const JPEG_QUALITY = 0.72;
const DEFAULT_CONFIG = {
  enabled: false,
  intervalMinutes: 10,
  order: [],
  activeId: "",
};

let databasePromise = null;

function clampInterval(value) {
  const number = Math.round(Number(value));
  if (!Number.isFinite(number)) return DEFAULT_CONFIG.intervalMinutes;
  return Math.max(1, Math.min(1440, number));
}

function uniqueIds(values) {
  return Array.from(new Set(
    (Array.isArray(values) ? values : [])
      .filter((value) => typeof value === "string" && value),
  ));
}

function normalizeConfig(value) {
  const source = value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
  return {
    enabled: Boolean(source.enabled),
    intervalMinutes: clampInterval(source.intervalMinutes),
    order: uniqueIds(source.order),
    activeId: typeof source.activeId === "string" ? source.activeId : "",
  };
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("IndexedDB 请求失败"));
  });
}

function transactionComplete(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error || new Error("IndexedDB 事务失败"));
    transaction.onabort = () => reject(transaction.error || new Error("IndexedDB 事务已取消"));
  });
}

function getRecordBytes(record) {
  const storedBytes = Number(record?.bytes);
  if (Number.isFinite(storedBytes) && storedBytes > 0) return storedBytes;
  const blobBytes = Number(record?.blob?.size);
  return Number.isFinite(blobBytes) && blobBytes > 0 ? blobBytes : 0;
}

function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("当前浏览器不支持 IndexedDB"));
      return;
    }
    const request = indexedDB.open(CUSTOM_BACKGROUND_DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(CUSTOM_BACKGROUND_STORE)) {
        const store = database.createObjectStore(CUSTOM_BACKGROUND_STORE, { keyPath: "id" });
        store.createIndex("addedAt", "addedAt", { unique: false });
      }
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => database.close();
      resolve(database);
    };
    request.onerror = () => reject(request.error || new Error("无法打开 IndexedDB"));
    request.onblocked = () => reject(new Error("IndexedDB 正在被其他页面占用，请关闭旧页面后重试"));
  });
  databasePromise.catch(() => {
    databasePromise = null;
  });
  return databasePromise;
}

async function readAllBackgroundRecords() {
  const database = await openDatabase();
  const transaction = database.transaction(CUSTOM_BACKGROUND_STORE, "readonly");
  const records = await requestResult(transaction.objectStore(CUSTOM_BACKGROUND_STORE).getAll());
  await transactionComplete(transaction);
  const normalizedRecords = Array.isArray(records) ? records : [];
  const repairedRecords = normalizedRecords.map((record) => {
    const storedBytes = Number(record?.bytes);
    if (Number.isFinite(storedBytes) && storedBytes > 0) return record;
    const blobBytes = Number(record?.blob?.size);
    return Number.isFinite(blobBytes) && blobBytes > 0
      ? { ...record, bytes: blobBytes }
      : record;
  });
  const repaired = repairedRecords.some(
    (record, index) => record !== normalizedRecords[index],
  );
  if (repaired) {
    const writeTransaction = database.transaction(CUSTOM_BACKGROUND_STORE, "readwrite");
    const store = writeTransaction.objectStore(CUSTOM_BACKGROUND_STORE);
    repairedRecords.forEach((record, index) => {
      if (record !== normalizedRecords[index]) store.put(record);
    });
    await transactionComplete(writeTransaction);
  }
  return repairedRecords;
}

function readStoredConfig() {
  try {
    const raw = window.localStorage.getItem(CUSTOM_BACKGROUND_KEY);
    return normalizeConfig(raw ? JSON.parse(raw) : {});
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

function writeStoredConfig(value) {
  const config = normalizeConfig(value);
  window.localStorage.setItem(CUSTOM_BACKGROUND_KEY, JSON.stringify(config));
  return config;
}

export function notifyCustomBackgroundChange() {
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(CUSTOM_BACKGROUND_EVENT));
  }
}

export function subscribeCustomBackgrounds(listener) {
  if (typeof window === "undefined") return () => {};
  const handler = () => listener();
  window.addEventListener(CUSTOM_BACKGROUND_EVENT, handler);
  return () => window.removeEventListener(CUSTOM_BACKGROUND_EVENT, handler);
}

export async function getConfig() {
  const config = readStoredConfig();
  const records = await readAllBackgroundRecords();
  const ids = new Set(records.map((record) => record.id));
  const order = uniqueIds([
    ...config.order.filter((id) => ids.has(id)),
    ...records
      .filter((record) => !config.order.includes(record.id))
      .sort((left, right) => Number(left.addedAt || 0) - Number(right.addedAt || 0))
      .map((record) => record.id),
  ]);
  const activeId = ids.has(config.activeId) ? config.activeId : (order[0] || "");
  return { ...config, order, activeId };
}

export async function setConfig(patch) {
  const current = await getConfig();
  const saved = writeStoredConfig({ ...current, ...patch });
  notifyCustomBackgroundChange();
  return saved;
}

export async function compressCustomBackground(file, { onStage } = {}) {
  const prepared = await prepareImageForImport(file, {
    maxSide: MAX_CUSTOM_BACKGROUND_SIDE,
    quality: JPEG_QUALITY,
    maxOutputBytes: MAX_CUSTOM_BACKGROUND_BYTES,
    minSide: 180,
    onStage,
  });
  return {
    id: `bg-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`,
    name: prepared.name || "背景图片",
    blob: prepared.blob,
    width: prepared.width,
    height: prepared.height,
    bytes: prepared.outputBytes,
    sourceBytes: prepared.sourceBytes,
    detectedType: prepared.detectedType,
  };
}

export async function addBackground(file, { onStage } = {}) {
  const saved = await compressCustomBackground(file, { onStage });
  const records = await readAllBackgroundRecords();
  if (records.length >= MAX_CUSTOM_BACKGROUNDS) {
    onStage?.({
      step: 5,
      label: "写入存储",
      status: "failed",
      detail: `QuotaExceededError: ${CUSTOM_BACKGROUND_FULL_MESSAGE}`,
    });
    return { ok: false, reason: CUSTOM_BACKGROUND_FULL_MESSAGE };
  }
  const totalBytes = records.reduce((sum, record) => sum + getRecordBytes(record), 0);
  if (totalBytes + saved.bytes > MAX_CUSTOM_BACKGROUND_TOTAL_BYTES) {
    onStage?.({
      step: 5,
      label: "写入存储",
      status: "failed",
      detail: `QuotaExceededError: ${CUSTOM_BACKGROUND_TOTAL_LIMIT_MESSAGE}`,
    });
    return { ok: false, reason: CUSTOM_BACKGROUND_TOTAL_LIMIT_MESSAGE };
  }

  const record = { ...saved, addedAt: Date.now() };
  onStage?.({ step: 5, label: "写入存储", status: "running" });
  try {
    const database = await openDatabase();
    const transaction = database.transaction(CUSTOM_BACKGROUND_STORE, "readwrite");
    transaction.objectStore(CUSTOM_BACKGROUND_STORE).put(record);
    await transactionComplete(transaction);

    const config = readStoredConfig();
    writeStoredConfig({
      ...config,
      order: [...config.order, record.id],
      activeId: config.activeId || record.id,
    });
    onStage?.({
      step: 5,
      label: "写入存储",
      status: "ok",
      detail: `IndexedDB ${saved.width}x${saved.height} ${Math.ceil(saved.bytes / 1024)}KB`,
    });
  } catch (error) {
    onStage?.({
      step: 5,
      label: "写入存储",
      status: "failed",
      detail: `${error?.name || "Error"}: ${error?.message || String(error)}`,
    });
    error.step = 5;
    error.stepLabel = "写入存储";
    error.rawName = String(error?.name || "Error");
    error.rawMessage = String(error?.message || error);
    throw error;
  }
  return { ok: true, image: record };
}

export async function listBackgrounds() {
  const [records, config] = await Promise.all([
    readAllBackgroundRecords(),
    getConfig(),
  ]);
  const byId = new Map(records.map((record) => [record.id, record]));
  const ordered = [
    ...config.order.map((id) => byId.get(id)).filter(Boolean),
    ...records
      .filter((record) => !config.order.includes(record.id))
      .sort((left, right) => Number(left.addedAt || 0) - Number(right.addedAt || 0)),
  ];
  return ordered.map((record) => ({
    id: record.id,
    name: record.name,
    width: Number(record.width || 0),
    height: Number(record.height || 0),
    bytes: getRecordBytes(record),
    url: URL.createObjectURL(record.blob),
  }));
}

export async function removeBackground(id) {
  const database = await openDatabase();
  const transaction = database.transaction(CUSTOM_BACKGROUND_STORE, "readwrite");
  transaction.objectStore(CUSTOM_BACKGROUND_STORE).delete(id);
  await transactionComplete(transaction);

  const config = readStoredConfig();
  const order = config.order.filter((value) => value !== id);
  writeStoredConfig({
    ...config,
    order,
    activeId: config.activeId === id ? (order[0] || "") : config.activeId,
  });
  notifyCustomBackgroundChange();
}

export function totalCustomBackgroundBytes(images) {
  return (Array.isArray(images) ? images : [])
    .reduce((sum, image) => sum + Number(image?.bytes || 0), 0);
}

export function revokeBackgroundUrls(images) {
  for (const image of Array.isArray(images) ? images : []) {
    if (image?.url) URL.revokeObjectURL(image.url);
  }
}
