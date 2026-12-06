import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import ImageImportDiagnostic from "./ImageImportDiagnostic";
import {
  MAX_CUSTOM_BACKGROUND_TOTAL_BYTES,
  MAX_CUSTOM_BACKGROUNDS,
  addBackground,
  getConfig,
  listBackgrounds,
  notifyCustomBackgroundChange,
  removeBackground,
  revokeBackgroundUrls,
  setConfig,
  subscribeCustomBackgrounds,
  totalCustomBackgroundBytes,
} from "../lib/customBackgrounds";
import {
  createImportDiagnostic,
  failImportDiagnostic,
  finishImportDiagnostic,
  updateImportDiagnostic,
} from "../lib/imageImport";
import useFilePickerFallback from "../lib/useFilePickerFallback";

const EMPTY_SETTINGS = {
  enabled: false,
  intervalMinutes: 10,
  order: [],
  activeId: "",
  images: [],
};

function traceImport(step, detail = {}) {
  if (!globalThis.__GAOSHU_QA_TRACE__) return;
  console.info(
    `[background-import] ${step} ${JSON.stringify({ at: performance.now(), ...detail })}`,
  );
}

function formatMegabytes(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "—";
  const megabytes = value / (1024 * 1024);
  if (megabytes < 0.01) {
    const precise = megabytes.toFixed(3);
    return `${precise === "0.000" ? "<0.001" : precise} MB`;
  }
  return `${megabytes.toFixed(2)} MB`;
}

export default function BackgroundSettings({ open, onClose, toast }) {
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [imageDiagnostic, setImageDiagnostic] = useState(null);

  const imagesRef = useRef([]);
  const loadSequence = useRef(0);
  const onCloseRef = useRef(onClose);
  const busyRef = useRef(busy);
  const totalBytes = totalCustomBackgroundBytes(settings.images);
  const storagePercent = Math.round(
    (totalBytes / MAX_CUSTOM_BACKGROUND_TOTAL_BYTES) * 100,
  );

  useEffect(() => {
    onCloseRef.current = onClose;
    busyRef.current = busy;
  }, [busy, onClose]);

  const refresh = useCallback(async () => {
    const loadId = ++loadSequence.current;
    setLoading(true);
    try {
      const [images, config] = await Promise.all([listBackgrounds(), getConfig()]);
      if (loadId !== loadSequence.current) {
        revokeBackgroundUrls(images);
        return;
      }
      const previousImages = imagesRef.current;
      imagesRef.current = images;
      setSettings({ ...config, images });
      revokeBackgroundUrls(previousImages);
    } catch (error) {
      if (loadId === loadSequence.current) {
        toast?.(error.message || "背景图读取失败");
      }
    } finally {
      if (loadId === loadSequence.current) setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    if (!open) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const unsubscribe = subscribeCustomBackgrounds(refresh);
    refresh();
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busyRef.current) onCloseRef.current();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("keydown", onKeyDown);
      unsubscribe();
      loadSequence.current += 1;
      revokeBackgroundUrls(imagesRef.current);
      imagesRef.current = [];
      document.body.style.overflow = previousOverflow;
    };
  }, [open, refresh]);

  const toggleEnabled = async () => {
    if (busy) return;
    try {
      const saved = await setConfig({ enabled: !settings.enabled });
      setSettings((current) => ({ ...current, ...saved }));
    } catch (error) {
      toast?.(error.message || "背景设置保存失败");
    }
  };

  const importImages = async (files) => {
    const picked = Array.from(files || []);
    traceImport("importImages:start", {
      count: picked.length,
      files: picked.map((file) => ({
        name: file.name,
        size: file.size,
        type: file.type,
      })),
    });
    if (!picked.length) {
      toast?.("没读到文件，请重新选择图片");
      traceImport("importImages:empty");
      return;
    }
    let diagnostic = createImportDiagnostic("background", picked);
    setImageDiagnostic(diagnostic);
    if (loading) {
      picked.forEach((_, index) => {
        const error = new Error("背景图还在读取中，请稍后再选");
        error.step = 1;
        diagnostic = failImportDiagnostic(diagnostic, index, error, 1);
      });
      setImageDiagnostic(diagnostic);
      toast?.("背景图还在读取中，请稍等");
      traceImport("importImages:loading");
      return;
    }
    if (busy) {
      picked.forEach((_, index) => {
        const error = new Error("正在处理上一批图片，请稍后");
        error.step = 1;
        diagnostic = failImportDiagnostic(diagnostic, index, error, 1);
      });
      setImageDiagnostic(diagnostic);
      toast?.("正在处理上一批图片，请稍等");
      traceImport("importImages:busy");
      return;
    }
    if (settings.images.length >= MAX_CUSTOM_BACKGROUNDS) {
      picked.forEach((_, index) => {
        const error = new Error("最多 40 张，请先删除已有背景图");
        error.name = "QuotaExceededError";
        error.step = 5;
        diagnostic = failImportDiagnostic(diagnostic, index, error, 5);
      });
      setImageDiagnostic(diagnostic);
      toast?.("最多 40 张");
      traceImport("importImages:count-limit", { current: settings.images.length });
      return;
    }

    setBusy(true);
    let succeeded = 0;
    let failed = 0;
    const reasons = [];
    const failureDetails = [];
    try {
      for (let index = 0; index < picked.length; index += 1) {
        setProgress(`正在处理 ${index + 1}/${picked.length}…`);
        traceImport("importImages:compress-start", {
          index: index + 1,
          count: picked.length,
          name: picked[index].name,
        });
        try {
          const result = await addBackground(picked[index], {
            onStage: (event) => {
              setImageDiagnostic((current) => (
                updateImportDiagnostic(current, index, event)
              ));
            },
          });
          if (result.ok) {
            succeeded += 1;
            setImageDiagnostic((current) => (
              finishImportDiagnostic(current, index, "success")
            ));
            traceImport("importImages:compress-done", {
              index: index + 1,
              name: result.image?.name,
              width: result.image?.width,
              height: result.image?.height,
            });
            continue;
          }
          failed += 1;
          const error = new Error(result.reason || "保存失败");
          error.name = "QuotaExceededError";
          error.step = 5;
          error.stepLabel = "写入存储";
          setImageDiagnostic((current) => (
            failImportDiagnostic(current, index, error, 5)
          ));
          traceImport("importImages:add-failed", {
            index: index + 1,
            reason: result.reason || "保存失败",
          });
          if (result.reason && !reasons.includes(result.reason)) reasons.push(result.reason);
          failureDetails.push(`${picked[index].name || "图片"}：${result.reason || "保存失败"}`);
        } catch (error) {
          failed += 1;
          const reason = error.message || "保存失败";
          setImageDiagnostic((current) => (
            failImportDiagnostic(current, index, error, 2)
          ));
          traceImport("importImages:catch", {
            index: index + 1,
            message: error.message || String(error),
            stack: error.stack || "",
          });
          if (!reasons.includes(reason)) reasons.push(reason);
          failureDetails.push(`${picked[index].name || "图片"}：${reason}`);
        }
      }

      notifyCustomBackgroundChange();
      traceImport("importImages:refresh-start", { succeeded, failed });
      await refresh();
      traceImport("importImages:refresh-done", {
        succeeded,
        failed,
        rendered: imagesRef.current.length,
      });
      if (picked.length === 1 && failed === 1 && succeeded === 0) {
        toast?.(reasons[0] || "图片导入失败");
      } else if (failed || picked.length > 1) {
        const details = failureDetails.slice(0, 3).join("；");
        const remaining = failureDetails.length > 3
          ? `；另有 ${failureDetails.length - 3} 张失败`
          : "";
        toast?.(`成功 ${succeeded} 张，失败 ${failed} 张${details ? `（${details}${remaining}）` : ""}`);
      } else if (succeeded) {
        toast?.(`已导入 ${succeeded} 张背景图`);
      }
    } finally {
      setBusy(false);
      setProgress("");
      traceImport("importImages:finally");
    }
  };

  const chooseImages = async (event) => {
    pickerFallback.clear();
    const input = event.currentTarget;
    const files = Array.from(event.target.files || []);
    traceImport("chooseImages:start", { count: files.length });
    try {
      await importImages(files);
    } finally {
      input.value = "";
      traceImport("chooseImages:finally");
    }
  };

  const pickerFallback = useFilePickerFallback(
    (input, files) => {
      importImages(files).finally(() => {
        input.value = "";
      });
    },
    () => {
      let diagnostic = createImportDiagnostic("background", [{}]);
      const error = new Error("相册已经返回，但没有收到 File 对象");
      error.name = "NotReadableError";
      error.step = 1;
      diagnostic = failImportDiagnostic(diagnostic, 0, error, 1);
      setImageDiagnostic(diagnostic);
      toast?.("没有收到图片文件；可能是相册取消了选择，或系统没有把 File 交回页面", 5200);
    },
  );

  const removeImage = async (id) => {
    if (busy) return;
    try {
      await removeBackground(id);
      await refresh();
      toast?.("已删除背景图");
    } catch (error) {
      toast?.(error.message || "背景图删除失败");
    }
  };

  const setIntervalDraft = (value) => {
    setSettings((current) => ({ ...current, intervalMinutes: value }));
  };

  const commitInterval = async () => {
    const number = Math.round(Number(settings.intervalMinutes));
    const intervalMinutes = Number.isFinite(number)
      ? Math.max(1, Math.min(1440, number))
      : 10;
    try {
      const saved = await setConfig({ intervalMinutes });
      setSettings((current) => ({ ...current, ...saved }));
    } catch (error) {
      toast?.(error.message || "轮换间隔保存失败");
    }
  };

  if (!open) return null;
  return createPortal(
    <section
      className="background-settings-panel"
      role="dialog"
      aria-modal="true"
      aria-labelledby="background-settings-title"
      data-background-settings
    >
      <header className="background-settings-head">
        <div>
          <span className="background-settings-kicker">全站生效</span>
          <h2 id="background-settings-title">界面背景</h2>
        </div>
        <button
          type="button"
          className="background-settings-close"
          aria-label="关闭背景设置"
          disabled={busy}
          onClick={onClose}
        >
          ×
        </button>
      </header>

      <div
        className="background-settings-body"
      >
        <p
          className={`background-storage-usage${storagePercent > 80 ? " is-warning" : ""}`}
          data-background-storage
          data-background-count={settings.images.length}
          data-background-bytes={totalBytes}
          title="按 IndexedDB 中压缩后 Blob 的实际字节数计算"
        >
          已用 {formatMegabytes(totalBytes)} / 上限 200 MB（{storagePercent}%）· 共 {settings.images.length} 张
          <small>图片压缩后只保存在这台设备的 IndexedDB 中</small>
        </p>

        <div className="background-setting-row">
          <span>
            <strong>启用自定义背景</strong>
            <small>首页、题库、练习、我的、老师页和运营页同步生效</small>
          </span>
          <button
            type="button"
            className={`background-switch${settings.enabled ? " is-on" : ""}`}
            aria-pressed={settings.enabled}
            disabled={busy || loading}
            onClick={toggleEnabled}
          >
            {settings.enabled ? "已开启" : "已关闭"}
          </button>
        </div>

        <div className="background-actions">
          <label className="btn btn-sm background-import">
            {busy ? (progress || "正在压缩…") : loading ? "正在读取…" : "从相册选择图片"}
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={busy || loading}
              onClick={pickerFallback.arm}
              onChange={chooseImages}
            />
          </label>
          <span className="background-count">
            已导入 {settings.images.length} / {MAX_CUSTOM_BACKGROUNDS} 张
          </span>
        </div>
        <ImageImportDiagnostic report={imageDiagnostic} label="背景导入" />

        {loading ? (
          <div className="background-empty">正在读取本机背景图…</div>
        ) : settings.images.length ? (
          <div className="background-thumb-grid">
            {settings.images.map((image) => (
              <figure className="background-thumb" key={image.id}>
                <img src={image.url} alt={image.name} loading="lazy" />
                <button
                  type="button"
                  aria-label={`删除 ${image.name}`}
                  title={`删除 ${image.name}`}
                  disabled={busy}
                  onClick={() => removeImage(image.id)}
                >
                  ×
                </button>
              </figure>
            ))}
          </div>
        ) : (
          <div className="background-empty">还没有背景图，可一次选择多张。</div>
        )}

        <label className="background-interval">
          <span>轮换间隔</span>
          <input
            className="input"
            type="number"
            min="1"
            max="1440"
            step="1"
            inputMode="numeric"
            disabled={busy || loading}
            value={settings.intervalMinutes}
            onChange={(event) => setIntervalDraft(event.target.value)}
            onBlur={commitInterval}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.currentTarget.blur();
            }}
          />
          <span>分钟</span>
        </label>
        <p className="background-local-note">单张最长边 1600、JPEG 0.72、不超过 350KB；刷新后仍会保留。</p>
      </div>
    </section>,
    document.body,
  );
}
