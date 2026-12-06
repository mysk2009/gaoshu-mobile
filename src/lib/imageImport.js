export const MAX_IMPORT_IMAGE_BYTES = 20 * 1024 * 1024;
export const IMAGE_IMPORT_TIMEOUT_MS = 15000;

const STEP_LABELS = [
  "收到文件",
  "读取字节",
  "解码图片",
  "压缩输出",
  "写入存储",
];

function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

function elapsed(startedAt) {
  return Math.max(0, Math.round(now() - startedAt));
}

function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(2)} MB`;
}

function safeName(file) {
  const name = String(file?.name || "").trim();
  return name || "(无文件名)";
}

function safeType(file) {
  const type = String(file?.type || "").trim();
  return type || "(空)";
}

function errorIdentity(error, fallbackMessage = "未知错误") {
  return {
    name: String(error?.name || "Error"),
    message: String(error?.message || error || fallbackMessage),
  };
}

function annotateError(error, step, label) {
  const identity = errorIdentity(error);
  const annotated = error instanceof Error
    ? error
    : new Error(identity.message);
  annotated.step = step;
  annotated.stepLabel = label || STEP_LABELS[step - 1] || "";
  annotated.rawName = identity.name;
  annotated.rawMessage = identity.message;
  return annotated;
}

function makeStepError(step, message, cause) {
  const causeIdentity = errorIdentity(cause, message);
  const error = new Error(message);
  error.name = causeIdentity.name;
  error.rawName = causeIdentity.name;
  error.rawMessage = causeIdentity.message;
  error.step = step;
  error.stepLabel = STEP_LABELS[step - 1] || "";
  return error;
}

function withTimeout(promise, message, timeout = IMAGE_IMPORT_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const error = new Error(message);
      error.name = "TimeoutError";
      reject(error);
    }, timeout);
    Promise.resolve(promise).then(
      (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function detectImageMime(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || []);
  const ascii = (start, end) => {
    if (data.length < end) return "";
    return String.fromCharCode(...data.slice(start, end));
  };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    data[0] === 0x89
    && ascii(1, 4) === "PNG"
    && data[4] === 0x0d
    && data[5] === 0x0a
    && data[6] === 0x1a
    && data[7] === 0x0a
  ) {
    return "image/png";
  }
  if (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a") {
    return "image/gif";
  }
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") {
    return "image/webp";
  }
  return "";
}

function imageFormatName(mime) {
  return {
    "image/jpeg": "JPEG",
    "image/png": "PNG",
    "image/gif": "GIF",
    "image/webp": "WebP",
  }[mime] || mime || "未知";
}

function emitStage(onStage, step, status, detail = "", extra = {}) {
  onStage?.({
    step,
    label: STEP_LABELS[step - 1] || "",
    status,
    detail,
    ...extra,
  });
}

function readWithFileReader(file, mode) {
  return new Promise((resolve, reject) => {
    if (typeof FileReader === "undefined") {
      const error = new Error("当前浏览器没有 FileReader");
      error.name = "NotSupportedError";
      reject(error);
      return;
    }

    let reader;
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      try {
        reader?.abort();
      } catch {
        // The timeout error below is the useful diagnostic.
      }
      const error = new Error(`读取超过 ${IMAGE_IMPORT_TIMEOUT_MS / 1000} 秒`);
      error.name = "TimeoutError";
      settle(reject, error);
    }, IMAGE_IMPORT_TIMEOUT_MS);

    try {
      reader = new FileReader();
    } catch (error) {
      settle(reject, error);
      return;
    }
    reader.onload = () => settle(resolve, reader.result);
    reader.onerror = () => settle(
      reject,
      reader.error || new Error("FileReader 读取失败"),
    );
    reader.onabort = () => {
      const error = new Error("文件读取被中断");
      error.name = "AbortError";
      settle(reject, error);
    };
    try {
      if (mode === "data-url") reader.readAsDataURL(file);
      else reader.readAsArrayBuffer(file);
    } catch (error) {
      settle(reject, error);
    }
  });
}

async function readFileBytes(file) {
  let readerFailure = null;
  try {
    const result = await readWithFileReader(file, "array-buffer");
    if (result instanceof ArrayBuffer) {
      return { bytes: new Uint8Array(result), method: "FileReader" };
    }
  } catch (error) {
    readerFailure = error;
  }

  if (typeof file?.arrayBuffer === "function") {
    try {
      const result = await withTimeout(
        file.arrayBuffer(),
        "读取超过 15 秒，可能图片过大或相册提供方没有返回内容",
      );
      if (result instanceof ArrayBuffer) {
        return {
          bytes: new Uint8Array(result),
          method: readerFailure ? "arrayBuffer（降级）" : "arrayBuffer",
        };
      }
    } catch (error) {
      const primary = errorIdentity(readerFailure, "FileReader 读取失败");
      const fallback = errorIdentity(error);
      throw makeStepError(
        2,
        `读取文件内容失败（FileReader: ${primary.name}: ${primary.message}；arrayBuffer: ${fallback.name}: ${fallback.message}）`,
        error,
      );
    }
  }

  const primary = errorIdentity(readerFailure, "读取文件内容失败");
  const fallback = typeof file?.arrayBuffer === "function"
    ? ""
    : "；此 File 也没有 arrayBuffer 方法";
  throw makeStepError(
    2,
    `读取文件内容失败（${primary.name}: ${primary.message}${fallback}）`,
    readerFailure,
  );
}

function imageElement(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      image.onload = null;
      image.onerror = null;
      callback(value);
    };
    const timer = setTimeout(() => {
      const error = new Error("图片解码超过 15 秒");
      error.name = "TimeoutError";
      settle(reject, error);
    }, IMAGE_IMPORT_TIMEOUT_MS);
    image.onload = () => settle(resolve, image);
    image.onerror = () => {
      const error = new Error("浏览器无法解码这个图片格式");
      error.name = "EncodingError";
      settle(reject, error);
    };
    image.src = src;
  });
}

async function decodeImage(blob) {
  let bitmapFailure = null;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await withTimeout(
        createImageBitmap(blob),
        "图片解码超过 15 秒",
      );
      return {
        source: bitmap,
        width: Number(bitmap.width || 0),
        height: Number(bitmap.height || 0),
        method: "ImageBitmap",
        cleanup: () => bitmap.close?.(),
      };
    } catch (error) {
      bitmapFailure = error;
    }
  }

  if (typeof URL?.createObjectURL !== "function") {
    throw makeStepError(3, "浏览器缺少图片解码能力", bitmapFailure);
  }
  const url = URL.createObjectURL(blob);
  try {
    const image = await imageElement(url);
    return {
        source: image,
        width: Number(image.naturalWidth || image.width || 0),
        height: Number(image.naturalHeight || image.height || 0),
        method: "Image（降级）",
      cleanup: () => {
        image.src = "";
        URL.revokeObjectURL(url);
      },
    };
  } catch (error) {
    URL.revokeObjectURL(url);
    const first = errorIdentity(bitmapFailure, "未尝试");
    const second = errorIdentity(error);
    throw makeStepError(
      3,
      `图片解码失败（ImageBitmap: ${first.name}: ${first.message}；Image: ${second.name}: ${second.message}）`,
      error,
    );
  }
}

function drawToCanvas(source, width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext("2d");
  if (!context) {
    const error = new Error("浏览器无法创建图片画布");
    error.name = "NotSupportedError";
    throw error;
  }
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function dataUrlToBlob(dataUrl, type) {
  const comma = dataUrl.indexOf(",");
  if (comma < 0) throw new Error("浏览器返回了无效图片数据");
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return new Blob([bytes], { type });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      try {
        resolve(dataUrlToBlob(canvas.toDataURL(type, quality), type));
      } catch (error) {
        reject(error);
      }
      return;
    }

    let settled = false;
    const settle = (callback, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      callback(value);
    };
    const timer = setTimeout(() => {
      const error = new Error("压缩图片超过 15 秒");
      error.name = "TimeoutError";
      settle(reject, error);
    }, IMAGE_IMPORT_TIMEOUT_MS);
    try {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            settle(resolve, blob);
            return;
          }
          try {
            settle(resolve, dataUrlToBlob(canvas.toDataURL(type, quality), type));
          } catch (error) {
            settle(reject, error);
          }
        },
        type,
        quality,
      );
    } catch (error) {
      settle(reject, error);
    }
  });
}

async function blobToDataUrl(blob) {
  return String(await readWithFileReader(blob, "data-url") || "");
}

export function createImportDiagnostic(kind, files) {
  const picked = Array.from(files || []);
  return {
    kind,
    startedAt: Date.now(),
    files: picked.map((file, index) => ({
      key: `${index}-${safeName(file)}-${Number(file?.size || 0)}`,
      status: "processing",
      finalDetail: "",
      steps: [{
        step: 1,
        label: STEP_LABELS[0],
        status: "ok",
        detail: `name=${safeName(file)}  size=${Number(file?.size || 0)}  type=${safeType(file)}`,
      }],
    })),
  };
}

export function updateImportDiagnostic(diagnostic, fileIndex, event) {
  if (!diagnostic?.files?.[fileIndex] || !event) return diagnostic;
  const files = diagnostic.files.slice();
  const previous = files[fileIndex];
  const steps = previous.steps.filter((item) => item.step !== event.step);
  steps.push(event);
  steps.sort((left, right) => left.step - right.step);
  files[fileIndex] = { ...previous, steps };
  return { ...diagnostic, files };
}

export function finishImportDiagnostic(
  diagnostic,
  fileIndex,
  status,
  finalDetail = "",
) {
  if (!diagnostic?.files?.[fileIndex]) return diagnostic;
  const files = diagnostic.files.slice();
  files[fileIndex] = {
    ...files[fileIndex],
    status,
    finalDetail,
  };
  return { ...diagnostic, files };
}

export function failImportDiagnostic(
  diagnostic,
  fileIndex,
  error,
  fallbackStep = 1,
) {
  if (!diagnostic?.files?.[fileIndex]) return diagnostic;
  const identity = errorIdentity(error);
  const step = Number(error?.step || fallbackStep);
  const label = error?.stepLabel || STEP_LABELS[step - 1] || "";
  const files = diagnostic.files.slice();
  const previous = files[fileIndex];
  const steps = previous.steps.filter((item) => item.step !== step);
  steps.push({
    step,
    label,
    status: "failed",
    detail: `${identity.name}: ${identity.message}`,
  });
  steps.sort((left, right) => left.step - right.step);
  files[fileIndex] = {
    ...previous,
    steps,
    status: "failed",
    finalDetail: `卡在第${"①②③④⑤"[step - 1] || step}步：${label}；${identity.name}: ${identity.message}`,
  };
  return { ...diagnostic, files };
}

export function importFileFailure(error, fallbackMessage = "导入失败") {
  const identity = errorIdentity(error, fallbackMessage);
  return {
    name: identity.name,
    message: identity.message,
    step: Number(error?.step || 0),
    stepLabel: String(error?.stepLabel || ""),
  };
}

export async function prepareImageForImport(
  file,
  {
    maxSide = 1280,
    mime = "image/jpeg",
    quality = 0.86,
    maxOutputBytes = 0,
    minSide = 240,
    toDataUrl = false,
    onStage,
  } = {},
) {
  if (!file || typeof file !== "object") {
    const error = makeStepError(1, "没有收到可读取的文件");
    emitStage(onStage, 1, "failed", `${error.rawName}: ${error.rawMessage}`);
    throw error;
  }

  const fileSize = Number(file.size || 0);
  if (fileSize > MAX_IMPORT_IMAGE_BYTES) {
    const error = makeStepError(
      2,
      `文件 ${formatBytes(fileSize)}，超过 20 MB 上限，请先换一张较小的图片`,
    );
    error.name = "FileTooLargeError";
    error.rawName = "FileTooLargeError";
    emitStage(onStage, 2, "failed", `${error.rawName}: ${error.rawMessage}`);
    throw error;
  }

  let readStarted = now();
  emitStage(onStage, 2, "running");
  let readResult;
  try {
    readResult = await readFileBytes(file);
  } catch (error) {
    emitStage(
      onStage,
      2,
      "failed",
      `${error.rawName || error.name || "Error"}: ${error.rawMessage || error.message}`,
    );
    throw annotateError(error, 2, STEP_LABELS[1]);
  }
  let bytes = readResult.bytes;
  if (!bytes.byteLength) {
    const error = makeStepError(
      2,
      "读取到 0 字节；相册提供方没有返回可读取内容，请重新选择图片",
    );
    error.name = "NotReadableError";
    error.rawName = "NotReadableError";
    emitStage(onStage, 2, "failed", `${error.rawName}: ${error.rawMessage}`);
    throw error;
  }

  const detectedMime = detectImageMime(bytes);
  if (!detectedMime) {
    const error = makeStepError(
      2,
      "文件头不是 JPG、PNG、GIF 或 WebP 签名，不能作为图片导入",
    );
    error.name = "UnsupportedFileError";
    error.rawName = "UnsupportedFileError";
    emitStage(onStage, 2, "failed", `${error.rawName}: ${error.rawMessage}`);
    throw error;
  }

  const sourceBytes = bytes.byteLength;
  emitStage(
    onStage,
    2,
    "ok",
    `${sourceBytes.toLocaleString("zh-CN")} bytes；${readResult.method}；文件头=${imageFormatName(detectedMime)}（${elapsed(readStarted)}ms）`,
  );

  const sourceBlob = new Blob([bytes], { type: detectedMime });
  bytes = null;
  let decoded;
  const decodeStarted = now();
  emitStage(onStage, 3, "running");
  try {
    decoded = await decodeImage(sourceBlob);
  } catch (error) {
    emitStage(
      onStage,
      3,
      "failed",
      `${error.rawName || error.name || "Error"}: ${error.rawMessage || error.message}`,
    );
    throw annotateError(error, 3, STEP_LABELS[2]);
  }
  const sourceWidth = Number(decoded.width || 0);
  const sourceHeight = Number(decoded.height || 0);
  if (!sourceWidth || !sourceHeight) {
    decoded.cleanup?.();
    const error = makeStepError(3, "图片尺寸为 0，浏览器没有拿到有效像素");
    error.name = "InvalidStateError";
    error.rawName = "InvalidStateError";
    emitStage(onStage, 3, "failed", `${error.rawName}: ${error.rawMessage}`);
    throw error;
  }
  emitStage(
    onStage,
    3,
    "ok",
    `${sourceWidth}x${sourceHeight}（${decoded.method}；${elapsed(decodeStarted)}ms）`,
  );

  const compressStarted = now();
  emitStage(onStage, 4, "running");
  let intermediate = null;
  try {
    let renderSource = decoded.source;
    let renderWidth = sourceWidth;
    let renderHeight = sourceHeight;
    const longestSourceSide = Math.max(sourceWidth, sourceHeight);
    if (longestSourceSide > Math.max(3200, maxSide * 2)) {
      const intermediateScale = Math.min(
        1,
        Math.max(2400, maxSide * 2) / longestSourceSide,
      );
      if (intermediateScale < 0.85) {
        intermediate = drawToCanvas(
          decoded.source,
          sourceWidth * intermediateScale,
          sourceHeight * intermediateScale,
        );
        renderSource = intermediate;
        renderWidth = intermediate.width;
        renderHeight = intermediate.height;
      }
    }

    const initialScale = Math.min(1, maxSide / Math.max(renderWidth, renderHeight));
    let scale = initialScale;
    let outputBlob;
    let outputWidth = 0;
    let outputHeight = 0;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      outputWidth = Math.max(1, Math.round(renderWidth * scale));
      outputHeight = Math.max(1, Math.round(renderHeight * scale));
      const canvas = scale >= 0.999 && renderSource === decoded.source
        ? drawToCanvas(decoded.source, outputWidth, outputHeight)
        : drawToCanvas(renderSource, outputWidth, outputHeight);
      outputBlob = await canvasToBlob(canvas, mime, quality);
      if (!maxOutputBytes || outputBlob.size <= maxOutputBytes) break;
      if (Math.min(outputWidth, outputHeight) <= minSide) break;
      scale *= 0.84;
    }

    if (!outputBlob) {
      const error = new Error("浏览器没有生成压缩图片");
      error.name = "InvalidStateError";
      throw error;
    }
    if (maxOutputBytes && outputBlob.size > maxOutputBytes) {
      const error = new Error(
        `压缩后 ${formatBytes(outputBlob.size)}，仍超过 ${formatBytes(maxOutputBytes)} 上限`,
      );
      error.name = "QuotaExceededError";
      throw error;
    }

    const dataUrl = toDataUrl ? await blobToDataUrl(outputBlob) : "";
    emitStage(
      onStage,
      4,
      "ok",
      `${outputWidth}x${outputHeight} ${mime.replace("image/", "")} ${formatBytes(outputBlob.size)}${toDataUrl ? "；已生成预览数据" : ""}（${elapsed(compressStarted)}ms）`,
    );
    return {
      blob: outputBlob,
      dataUrl,
      name: safeName(file) === "(无文件名)" ? "图片" : safeName(file),
      sourceType: safeType(file),
      detectedType: detectedMime,
      sourceBytes,
      outputBytes: outputBlob.size,
      sourceWidth,
      sourceHeight,
      width: outputWidth,
      height: outputHeight,
    };
  } catch (error) {
    const identity = errorIdentity(error);
    emitStage(
      onStage,
      4,
      "failed",
      `${identity.name}: ${identity.message}`,
    );
    throw annotateError(error, 4, STEP_LABELS[3]);
  } finally {
    intermediate = null;
    decoded.cleanup?.();
  }
}
