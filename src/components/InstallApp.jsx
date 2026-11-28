import React, { useEffect, useState } from "react";
import Modal from "./Modal";

function isStandaloneMode() {
  return window.matchMedia?.("(display-mode: standalone)").matches
    || window.navigator.standalone === true;
}

function detectPlatform() {
  const ua = window.navigator.userAgent || "";
  if (/iPhone|iPad|iPod/i.test(ua)) return "ios";
  if (/Android/i.test(ua)) return "android";
  return "other";
}

function isWechatBrowser() {
  return /MicroMessenger/i.test(window.navigator.userAgent || "");
}

export default function InstallApp() {
  const [promptEvent, setPromptEvent] = useState(null);
  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState("other");
  const [guideOpen, setGuideOpen] = useState(false);
  const [wechat, setWechat] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (isStandaloneMode()) {
      setVisible(false);
      return undefined;
    }

    setPlatform(detectPlatform());
    setWechat(isWechatBrowser());
    setVisible(true);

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

    window.addEventListener("beforeinstallprompt", capturePrompt);
    window.addEventListener("appinstalled", installed);

    if (window.__gaoshuDeferredInstallPrompt) {
      setPromptEvent(window.__gaoshuDeferredInstallPrompt);
    }

    return () => {
      window.removeEventListener("beforeinstallprompt", capturePrompt);
      window.removeEventListener("appinstalled", installed);
    };
  }, []);

  if (!visible) return null;

  const install = async () => {
    if (wechat) {
      setCopied(false);
      setGuideOpen(true);
      return;
    }
    const deferred = promptEvent || window.__gaoshuDeferredInstallPrompt;
    if (deferred?.prompt) {
      await deferred.prompt();
      const choice = await deferred.userChoice;
      window.__gaoshuDeferredInstallPrompt = null;
      setPromptEvent(null);
      if (choice?.outcome === "accepted") setVisible(false);
      return;
    }
    setGuideOpen(true);
  };

  const ios = platform === "ios";
  const currentUrl = typeof window === "undefined" ? "" : window.location.href;

  const copyCurrentUrl = async () => {
    try {
      await window.navigator.clipboard.writeText(currentUrl);
      setCopied(true);
    } catch {
      const input = document.getElementById("wechat-current-url");
      input?.focus();
      input?.select();
      setCopied(document.execCommand?.("copy") === true);
    }
  };

  return (
    <>
      <div className="install-entry">
        <button
          type="button"
          className="btn wb-hero-action install-app-button"
          onClick={install}
          aria-haspopup={ios || wechat ? "dialog" : undefined}
        >
          <svg
            className="wb-hero-action-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <rect x="6" y="2.5" width="12" height="19" rx="2.5" />
            <path d="M10 5h4M11 18.5h2" />
            <path d="M12 8.5v6M9.8 12.3 12 14.5l2.2-2.2" />
          </svg>
          安装到手机
        </button>
        {wechat && (
          <p className="install-wechat-inline">微信内不能直接安装，点上方按钮查看浏览器打开方式</p>
        )}
      </div>

      {guideOpen && (
        <Modal
          title={wechat ? "在浏览器中打开并安装" : ios ? "安装到 iPhone" : "安装到手机"}
          onClose={() => setGuideOpen(false)}
          width={430}
        >
          {wechat ? (
            <div className="install-guide install-wechat-guide">
              <div className="install-wechat-alert">
                <strong>微信内置浏览器不支持 PWA 安装</strong>
                <p>请点右上角 ··· → 在浏览器打开，然后在浏览器菜单里选择“安装应用”或“添加到主屏幕”。</p>
              </div>
              <label className="install-url-label" htmlFor="wechat-current-url">当前链接</label>
              <div className="install-url-row">
                <input id="wechat-current-url" readOnly value={currentUrl} onFocus={(event) => event.target.select()} />
                <button type="button" className="btn btn-sm" onClick={copyCurrentUrl}>
                  {copied ? "已复制" : "复制链接"}
                </button>
              </div>
            </div>
          ) : ios ? (
            <div className="install-guide">
              <p>在 Safari 中按下面两步操作，即可从主屏幕打开题库：</p>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 15V3M8 7l4-4 4 4" />
                    <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
                  </svg>
                </span>
                <span><strong>1. 点 Safari 底部的分享按钮</strong><small>图标是一个方框带向上箭头。</small></span>
              </div>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="3" width="16" height="18" rx="2.5" />
                    <path d="M12 8v8M8 12h8" />
                  </svg>
                </span>
                <span><strong>2. 选择「添加到主屏幕」</strong><small>再点右上角「添加」，以后从桌面图标直接打开。</small></span>
              </div>
              <div className="install-guide-browser" aria-hidden="true">
                <span>Safari</span>
                <span className="install-guide-share">□↑</span>
              </div>
            </div>
          ) : (
            <div className="install-guide">
              <p>浏览器尚未准备好系统安装框时，可从菜单手动安装：</p>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <circle cx="12" cy="5" r="1" />
                    <circle cx="12" cy="12" r="1" />
                    <circle cx="12" cy="19" r="1" />
                  </svg>
                </span>
                <span><strong>1. 点浏览器右上角菜单</strong><small>通常是三个点。</small></span>
              </div>
              <div className="install-guide-step">
                <span className="install-guide-icon" aria-hidden="true">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
                    <path d="M12 7v7M9.5 11.5 12 14l2.5-2.5" />
                  </svg>
                </span>
                <span><strong>2. 选择「安装应用」或「添加到主屏幕」</strong><small>安装完成后，从手机桌面图标直接打开。</small></span>
              </div>
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
