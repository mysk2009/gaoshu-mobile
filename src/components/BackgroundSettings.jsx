import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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

const EMPTY_SETTINGS = {
  enabled: false,
  intervalMinutes: 10,
  order: [],
  activeId: "",
  images: [],
};

function formatMegabytes(bytes) {
  return (Number(bytes || 0) / (1024 * 1024)).toFixed(1);
}

export default function BackgroundSettings({ open, onClose, toast }) {
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState("");
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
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
    try {
      const [images, config] = await Promise.all([listBackgrounds(), getConfig()]);
      if (loadId !== loadSequence.current) {
        revokeBackgroundUrls(images);
        return;
      }
      const previousImages = imagesRef.current;
      imagesRef.current = images;
      setSettings({ ...config, images });
      setLoading(false);
      revokeBackgroundUrls(previousImages);
    } catch (error) {
      if (loadId === loadSequence.current) {
        setLoading(false);
        toast?.(error.message || "背景图读取失败");
      }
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
    if (!picked.length || busy || loading) return;
    const imageFiles = picked.filter((file) => (
      String(file.type || "").startsWith("image/")
      || /\.(png|jpe?g|gif|webp|bmp|avif|svg)$/i.test(file.name || "")
    ));
    if (!imageFiles.length) {
      toast?.("只能选择图片");
      return;
    }
    if (imageFiles.length < picked.length) toast?.("已忽略非图片文件");
    if (settings.images.length >= MAX_CUSTOM_BACKGROUNDS) {
      toast?.("最多 40 张");
      return;
    }

    setBusy(true);
    let succeeded = 0;
    let failed = 0;
    const reasons = [];
    const failureDetails = [];
    let stoppedForCount = false;
    try {
      for (let index = 0; index < imageFiles.length; index += 1) {
        if (stoppedForCount) {
          failed += imageFiles.length - index;
          break;
        }
        setProgress(`正在压缩 ${index + 1}/${imageFiles.length}…`);
        try {
          const result = await addBackground(imageFiles[index]);
          if (result.ok) {
            succeeded += 1;
            continue;
          }
          failed += 1;
          if (result.reason && !reasons.includes(result.reason)) reasons.push(result.reason);
          failureDetails.push(`${imageFiles[index].name || "图片"}：${result.reason || "保存失败"}`);
          if (result.reason === "最多 40 张") stoppedForCount = true;
        } catch (error) {
          failed += 1;
          const reason = error.message || "保存失败";
          if (!reasons.includes(reason)) reasons.push(reason);
          failureDetails.push(`${imageFiles[index].name || "图片"}：${reason}`);
        }
      }

      notifyCustomBackgroundChange();
      await refresh();
      if (imageFiles.length === 1 && failed === 1 && succeeded === 0) {
        toast?.(reasons[0] || "图片导入失败");
      } else if (failed || imageFiles.length > 1) {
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
    }
  };

  const chooseImages = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    await importImages(files);
  };

  const onDragEnter = (event) => {
    event.preventDefault();
    if (!event.dataTransfer?.types?.includes("Files")) return;
    dragDepth.current += 1;
    setDragging(true);
  };

  const onDragOver = (event) => {
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
  };

  const onDragLeave = (event) => {
    event.preventDefault();
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragging(false);
  };

  const onDrop = (event) => {
    event.preventDefault();
    dragDepth.current = 0;
    setDragging(false);
    importImages(event.dataTransfer?.files);
  };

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
        className={`background-settings-body${dragging ? " is-dragging" : ""}`}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <p
          className={`background-storage-usage${storagePercent > 80 ? " is-warning" : ""}`}
          data-background-storage
          data-background-count={settings.images.length}
          data-background-bytes={totalBytes}
          title="按 IndexedDB 中压缩后 Blob 的实际字节数计算"
        >
          已用 {formatMegabytes(totalBytes)} MB / 上限 200 MB（{storagePercent}%）· 共 {settings.images.length} 张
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
            {busy ? (progress || "正在压缩…") : loading ? "正在读取…" : "多选上传"}
            <input
              type="file"
              accept="image/*"
              multiple
              disabled={busy || loading}
              onChange={chooseImages}
            />
          </label>
          <span className="background-count">
            已导入 {settings.images.length} / {MAX_CUSTOM_BACKGROUNDS} 张
          </span>
        </div>
        <span className="background-drop-hint">
          {dragging ? "松手开始导入" : "也可以直接把多张图片拖到这里"}
        </span>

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
