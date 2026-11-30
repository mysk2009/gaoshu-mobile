const WEBVIEW_UA_TOKEN = /\bwv\b/i;

/**
 * Detect Android WebView shells. Returns false outside a browser-like
 * environment so callers do not need to repeat environment checks.
 */
export function isWebView() {
  if (typeof window === "undefined") return false;

  const userAgent = window.navigator?.userAgent || "";
  return (
    WEBVIEW_UA_TOKEN.test(userAgent) ||
    window.AndroidBridge != null ||
    window.ReactNativeWebView != null
  );
}
