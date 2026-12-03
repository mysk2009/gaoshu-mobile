import ReactDOM from "react-dom/client";
import { BrowserRouter } from "react-router-dom";
import "katex/dist/katex.min.css";
import "./styles/tokens.css";
import "./styles/premium.css";
import "./styles/mobile-fix.css";
import "./styles/redesign.css";
import "./styles/round3.css";
import "./styles/round4.css";
import "./styles/round5.css";
import "./styles/round6.css";
import "./styles/round9.css";
import "./styles/round10.css";
import "./styles/round12.css";
import "./styles/visual-upgrade.css";
import "./styles/visual-2026.css";
import "./styles/motion-2026.css";
import "./styles/print.css";
import App from "./App";

window.__gaoshuDeferredInstallPrompt = null;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  window.__gaoshuDeferredInstallPrompt = event;
});

ReactDOM.createRoot(document.getElementById("root")).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
);

const BOOT_SPLASH_HOLD_MS = 140;
const BOOT_SPLASH_FADE_MS = 400;
const bootSplash = document.getElementById("boot-splash");

function removeBootSplash() {
  bootSplash?.remove();
}

function dismissBootSplash() {
  if (!bootSplash?.isConnected) return;

  bootSplash.addEventListener(
    "transitionend",
    (event) => {
      if (event.target === bootSplash && event.propertyName === "opacity") {
        removeBootSplash();
      }
    },
    { once: true },
  );
  bootSplash.classList.add("boot-splash--out");
  window.setTimeout(removeBootSplash, BOOT_SPLASH_FADE_MS);
}

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    if (!bootSplash) return;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      window.setTimeout(dismissBootSplash, BOOT_SPLASH_HOLD_MS);
      return;
    }

    const logoPath = bootSplash.querySelector(".boot-splash-mark path");
    const drawAnimation = logoPath?.getAnimations?.()[0];

    if (drawAnimation) {
      drawAnimation.finished
        .then(() => window.setTimeout(dismissBootSplash, BOOT_SPLASH_HOLD_MS))
        .catch(removeBootSplash);
      return;
    }

    // Fallback for browsers without the Web Animations API.
    window.setTimeout(dismissBootSplash, 1200 + BOOT_SPLASH_HOLD_MS);
  });
});

const UPDATE_NOTICE_ID = "gaoshu-sw-update-notice";
const SKIP_WAITING_MESSAGE = "SKIP_WAITING";
let isApplyingUpdate = false;
let hasReloadedForControllerChange = false;

function reloadForControllerChange() {
  if (hasReloadedForControllerChange) return;
  hasReloadedForControllerChange = true;
  window.location.reload();
}

function showUpdateNotice(registration) {
  if (document.getElementById(UPDATE_NOTICE_ID)) return;

  const notice = document.createElement("div");
  notice.id = UPDATE_NOTICE_ID;
  notice.setAttribute("role", "status");
  notice.setAttribute("aria-live", "polite");
  Object.assign(notice.style, {
    position: "fixed",
    left: "16px",
    right: "16px",
    bottom: "calc(16px + env(safe-area-inset-bottom))",
    zIndex: "9999",
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
  });

  const button = document.createElement("button");
  button.type = "button";
  button.textContent = "有新版本，点这里更新";
  Object.assign(button.style, {
    pointerEvents: "auto",
    border: "1px solid rgba(255, 255, 255, 0.22)",
    borderRadius: "999px",
    background: "#173f35",
    color: "#fff",
    boxShadow: "0 8px 24px rgba(23, 63, 53, 0.24)",
    cursor: "pointer",
    fontSize: "14px",
    lineHeight: "20px",
    padding: "10px 16px",
  });
  button.addEventListener("click", () => {
    if (!registration.waiting || isApplyingUpdate) return;

    isApplyingUpdate = true;
    button.disabled = true;
    button.textContent = "正在更新…";
    registration.waiting.postMessage({ type: SKIP_WAITING_MESSAGE });
  });

  notice.append(button);
  document.body.append(notice);
}

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.addEventListener(
      "controllerchange",
      reloadForControllerChange,
    );
    window.__gaoshuReloadForServiceWorkerUpdate = reloadForControllerChange;

    navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { updateViaCache: "none" })
      .then((registration) => {
        window.__gaoshuServiceWorker = registration;

        const showWaitingUpdate = () => {
          if (navigator.serviceWorker.controller && registration.waiting) {
            showUpdateNotice(registration);
          }
        };

        const watchInstallingWorker = () => {
          const worker = registration.installing;
          if (!worker) return;

          worker.addEventListener("statechange", () => {
            if (worker.state === "installed") showWaitingUpdate();
          });
          if (worker.state === "installed") showWaitingUpdate();
        };

        registration.addEventListener("updatefound", watchInstallingWorker);
        watchInstallingWorker();
        showWaitingUpdate();
        registration.update().catch((error) => {
          window.__gaoshuServiceWorkerUpdateError = String(error);
        });
      })
      .catch((error) => {
        window.__gaoshuServiceWorkerError = String(error);
        console.error("Service Worker 注册失败", error);
      });
  });
}
