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
import "./styles/motion-trim.css";
import "./styles/ai-controls.css";
import "./styles/shijie-chat.css";
import "./styles/scratchpad.css";
import "./styles/tablet-layout.css";
import "./styles/exam-mode.css";
import "./styles/print.css";
import "./styles/exam-mode-final.css";
import "./styles/mobile-exam-fold.css";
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

const BOOT_SPLASH_HOLD_MS = 40;
const bootSplash = document.getElementById("boot-splash");

function removeBootSplash() {
  bootSplash?.remove();
}

requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    window.setTimeout(removeBootSplash, BOOT_SPLASH_HOLD_MS);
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
