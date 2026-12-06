import { useCallback, useEffect, useRef } from "react";

const RETURN_GRACE_MS = 1200;
const MAX_PICKER_WAIT_MS = 30000;

export default function useFilePickerFallback(onFiles, onMissing) {
  const watchRef = useRef(null);

  const clear = useCallback(() => {
    const watch = watchRef.current;
    if (!watch) return;
    watchRef.current = null;
    watch.cleanup();
  }, []);

  const arm = useCallback((event) => {
    const input = event.currentTarget;
    clear();

    let leftPage = false;
    let returnTimer = 0;
    const hardTimer = window.setTimeout(() => check(), MAX_PICKER_WAIT_MS);
    const watch = {};

    const cleanup = () => {
      window.clearTimeout(hardTimer);
      window.clearTimeout(returnTimer);
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("focus", onWindowFocus);
    };

    const check = () => {
      if (watchRef.current !== watch) return;
      const files = Array.from(input.files || []);
      clear();
      if (files.length) onFiles(input, files);
      else onMissing(input);
    };

    const onVisibility = () => {
      if (document.visibilityState === "hidden") {
        leftPage = true;
        return;
      }
      if (!leftPage) return;
      window.clearTimeout(returnTimer);
      returnTimer = window.setTimeout(check, RETURN_GRACE_MS);
    };

    const onWindowBlur = () => {
      leftPage = true;
    };

    const onWindowFocus = () => {
      if (!leftPage) return;
      window.clearTimeout(returnTimer);
      returnTimer = window.setTimeout(check, RETURN_GRACE_MS);
    };

    watch.cleanup = cleanup;
    watchRef.current = watch;
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("focus", onWindowFocus);
  }, [clear, onFiles, onMissing]);

  useEffect(() => clear, [clear]);

  return { arm, clear };
}
