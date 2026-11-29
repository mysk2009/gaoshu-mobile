import React, { useEffect, useState } from "react";
import Modal from "./Modal";

const INSTALL_DISMISS_KEY = "gs_install_prompt_dismissed";
const APP_UA_TOKEN = "GaoshuTikuApp";
const APP_DISPLAY_MODES = ["standalone", "fullscreen", "minimal-ui"];

function displayModeMediaQueries() {
  if (typeof window === "undefined") return [];
  return APP_DISPLAY_MODES.map((mode) => window.matchMedia?.(`(display-mode: ${mode})`)).filter(Boolean);
}

export function isInstallPromptDismissed() {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(INSTALL_DISMISS_KEY) === "1";
  } catch {
    return false;
  }
}

export function isRunningAsInstalledApp() {
  if (typeof window === "undefined") return false;
  const ua = window.navigator?.userAgent || "";
  return displayModeMediaQueries().some((query) => query.matches)
    || window.navigator?.standalone === true
    || new RegExp(APP_UA_TOKEN, "i").test(ua);
}

export function isStandaloneMode() {
  return isRunningAsInstalledApp();
}

export function isInstallPromptSuppressed() {
  return isRunningAsInstalledApp() || isInstallPromptDismissed();
}

function detectEnvironment() {
  const ua = window.navigator.userAgent || "";
  const ios = /iPhone|iPad|iPod/i.test(ua);
  const android = /Android/i.test(ua);
  const wechat = /MicroMessenger/i.test(ua);
  const qq = /(?: QQ\/|QQLiveBrowser|MQQBrowser)/i.test(ua);
  const limitedBrowser = /UCBrowser|Quark|baiduboxapp|baidubrowser/i.test(ua);

  return {
    ios,
    android,
    wechat,
    qq,
    limitedBrowser,
    blocked: wechat || qq || limitedBrowser,
    browserName: wechat
      ? "微信"
      : qq
        ? "QQ"
        : limitedBrowser
          ? "当前浏览器"
          : ios
            ? "Safari"
            : android
              ? "安卓浏览器"
              : "浏览器",
  };
}

export default function InstallApp({ open = false, mode = "entry", onClose } = {}) {
  const [promptEvent, setPromptEvent] = useState(null);
  const [visible, setVisible] = useState(false);
  const [environment, setEnvironment] = useState(null);
  const [guideOpen, setGuideOpen] = useState(Boolean(open));
  const [copyState, setCopyState] = useState("idle");

  useEffect(() => {
    const mediaQueries = displayModeMediaQueries();
    const syncVisible = () => setVisible(!isInstallPromptSuppressed());

    setEnvironment(detectEnvironment());
    syncVisible();

    const capturePrompt = (event) => {
      event.preventDefault();
      window.__gaoshuDeferredInstallPrompt = event;
      setPromptEvent(event);
    };
    const installed = () => {
      window.__gaoshuDeferredInstallPrompt = null;
      setPromptEvent(null);
      setVisible(false);
      setGuideOpen(false);
    };
    const onDisplayModeChange = () => syncVisible();

    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", installed);
    mediaQueries.forEach((query) => query.addEventListener?.("change", onDisplayModeChange));

    if (window.__gaoshuDeferredInstallPrompt) {
      setPromptEvent(window.__gaoshuDeferredInstallPrompt);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", installed);
      mediaQueries.forEach((query) => query.removeEventListener?.("change", onDisplayModeChange));
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setCopyState("idle");
    setGuideOpen(true);
  }, [open]);

  if (!environment || !visible) return null;

  const currentUrl = window.location.href;
  const hasPrompt = Boolean(
    promptEvent?.prompt || window.__gaoshuDeferredInstallPrompt?.prompt,
  );

  const openGuide = () => {
    setCopyState("idle");
    setGuideOpen(true);
  };

  const closeGuide = () => {
    try {
      localStorage.setItem(INSTALL_DISMISS_KEY, "1");
    } catch (e) {
      // Privacy modes may block storage; the dialog still closes.
    }
    setVisible(false);
    setGuideOpen(false);
    onClose?.();
  };

  const install = async () => {
    if (environment.blocked || environment.ios) {
      openGuide();
      return;
    }

    const deferred = promptEvent || window.__gaoshuDeferredInstallPrompt;
    if (!deferred?.prompt) {
      openGuide();
      return;
    }

    try {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      window.__gaoshuDeferredInstallPrompt = null;
      setPromptEvent(null);
      if (choice?.outcome === "accepted") setVisible(false);
    } catch {
      openGuide();
    }
  };

  const copyCurrentUrl = async () => {
    try {
      await window.navigator.clipboard.writeText(currentUrl);
      setCopyState("copied");
      return;
    } catch {
      const input = document.getElementById("install-current-url");
      input?.focus();
      input?.select();
      setCopyState(document.execCommand?.("copy") === true ? "copied" : "manual");
    }
  };

  const buttonHint = environment.wechat
    ? "微信内不可安装，查看浏览器打开方法"
    : environment.qq || environment.limitedBrowser
      ? "当前内置浏览器不支持，查看换浏览器方法"
      : environment.ios
        ? "Safari 分享 → 添加到主屏幕"
        : hasPrompt
          ? "点一下，调出系统安装框"
          : "查看当前浏览器的安装步骤";

  const guideTitle = environment.wechat
    ? "微信内不能直接安装"
    : environment.qq
      ? "QQ 内不能直接安装"
      : environment.limitedBrowser
        ? "请换到系统浏览器安装"
        : environment.ios
          ? "安装到 iPhone"
          : "安装到手机";

  const showEntry = mode === "entry";

  return (
    <>
      {showEntry && (
        <div className="install-entry">
        <button
          type="button"
          className="install-app-button"
          onClick={install}
          aria-haspopup="dialog"
        >
          <span className="install-app-icon" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
              <path d="M10 5h4M11 18.5h2" />
              <path d="M12 8.5v6M9.8 12.3 12 14.5l2.2-2.2" />
            </svg>
          </span>
          <span className="install-app-copy">
            <strong>安装到手机</strong>
            <small>{buttonHint}</small>
          </span>
          <span className="install-app-arrow" aria-hidden="true">→</span>
        </button>
        </div>
      )}

      {guideOpen && (
        <Modal
          title={guideTitle}
          onClose={closeGuide}
          width={440}
          className="install-guide-modal"
        >
          {environment.blocked ? (
            <div className="install-guide install-wechat-guide">
              <div className="install-wechat-alert" role="alert">
                <strong>
                  {environment.wechat
                    ? "当前是微信内置浏览器，装不了"
                    : environment.qq
                      ? "当前是 QQ 内置浏览器，装不了"
                      : `${environment.browserName}可能不支持直接安装`}
                </strong>
                <p>
                  点右上角 <b>···</b> → <b>在浏览器打开</b>，
                  再点「安装到手机」完成安装。
                </p>
              </div>
              <label className="install-url-label" htmlFor="install-current-url">
                网址（可长按或复制）
              </label>
              <div className="install-url-row">
                <input
                  id="install-current-url"
                  readOnly
                  value={currentUrl}
                  onFocus={(event) => event.target.select()}
                />
                <button type="button" className="btn btn-sm" onClick={copyCurrentUrl}>
                  {copyState === "copied" ? "已复制" : copyState === "manual" ? "请长按复制" : "复制网址"}
                </button>
              </div>
            </div>
          ) : environment.ios ? (
            <div className="install-guide">
              <p>请用 Safari 打开本页，按下面三步添加到主屏幕：</p>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 15V3M8 7l4-4 4 4" />
                    <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
                  </svg>
                </span>
                <span>
                  <strong>1. 点 Safari 底部的分享图标</strong>
                  <small>图标是一个方框带向上箭头。</small>
                </span>
              </div>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="3" width="16" height="18" rx="2.5" />
                    <path d="M12 8v8M8 12h8" />
                  </svg>
                </span>
                <span>
                  <strong>2. 选择「添加到主屏幕」</strong>
                  <small>在分享菜单中向下滑动即可找到。</small>
                </span>
              </div>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m5 12 4 4L19 6" />
                  </svg>
                </span>
                <span>
                  <strong>3. 点右上角「添加」</strong>
                  <small>完成后从桌面图标直接打开题库。</small>
                </span>
              </div>
              <div className="install-guide-browser" aria-hidden="true">
                <span>Safari</span>
                <span className="install-guide-share">□↑</span>
              </div>
            </div>
          ) : (
            <div className="install-guide">
              <p>浏览器还没弹出系统安装框时，可从菜单手动安装：</p>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="5" r="1" />
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="12" cy="19" r="1" />
                  </svg>
                </span>
                <span>
                  <strong>1. 点浏览器右上角菜单</strong>
                  <small>Chrome 是三个点，Edge 是“…”菜单。</small>
                </span>
              </div>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
                    <path d="M12 7v7M9.5 11.5 12 14l2.5-2.5" />
                  </svg>
                </span>
                <span>
                  <strong>2. 选择「安装应用」或「添加到主屏幕」</strong>
                  <small>安装完成后，从手机桌面图标直接打开。</small>
                </span>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}

export function InstallAppLauncher({
  className = "btn btn-sm btn-quiet",
  label = "安装到手机",
} = {}) {
  const [open, setOpen] = useState(false);
  const [suppressed, setSuppressed] = useState(() => isInstallPromptSuppressed());

  useEffect(() => {
    const mediaQueries = displayModeMediaQueries();
    const sync = () => setSuppressed(isInstallPromptSuppressed());
    const onInstalled = () => setSuppressed(true);
    window.addEventListener("appinstalled", onInstalled);
    mediaQueries.forEach((query) => query.addEventListener?.("change", sync));
    sync();
    return () => {
      window.removeEventListener("appinstalled", onInstalled);
      mediaQueries.forEach((query) => query.removeEventListener?.("change", sync));
    };
  }, []);

  if (suppressed) return null;

  return (
    <>
      <button
        type="button"
        className={className}
        data-install-entry="manual"
        onClick={() => setOpen(true)}
      >
        {label}
      </button>
      <InstallApp
        open={open}
        mode="dialog"
        onClose={() => {
          setOpen(false);
          if (isInstallPromptSuppressed()) setSuppressed(true);
        }}
      />
    </>
  );
}
