import { useEffect, useState } from "react";

const DISMISS_DELAY_MS = 1000;
const FADE_DURATION_MS = 240;

export default function AutoDismissStatus({ children, className = "" }) {
  const [visible, setVisible] = useState(true);
  const [leaving, setLeaving] = useState(false);

  useEffect(() => {
    const fadeTimer = window.setTimeout(() => setLeaving(true), DISMISS_DELAY_MS);
    const removeTimer = window.setTimeout(
      () => setVisible(false),
      DISMISS_DELAY_MS + FADE_DURATION_MS,
    );

    return () => {
      window.clearTimeout(fadeTimer);
      window.clearTimeout(removeTimer);
    };
  }, []);

  if (!visible) return null;

  const classes = [
    "auto-dismiss-status",
    leaving ? "is-leaving" : "",
    className,
  ].filter(Boolean).join(" ");

  return (
    <div
      className={classes}
      data-floating-bottom
      role="status"
      aria-live="polite"
    >
      {children}
    </div>
  );
}
