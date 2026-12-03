import React, { useEffect, useId, useRef, useState } from "react";
import * as api from "../lib/api";
import { useApp } from "../App";

const STAR_PATH = "M12 3 14.021 9.219 20.559 9.219 15.269 13.062 17.291 19.281 12 15.438 6.709 19.281 8.731 13.062 3.441 9.219 9.979 9.219Z";

export default function FavoriteButton({
  questionId, initialFavorited = false, className = "",
}) {
  const { user, toast } = useApp();
  const gradientId = `favorite-gradient-${useId().replace(/:/g, "")}`;
  const [favorited, setFavorited] = useState(!!initialFavorited);
  const [busy, setBusy] = useState(false);
  const [motion, setMotion] = useState("");
  const motionTimerRef = useRef(0);

  useEffect(() => {
    setFavorited(!!initialFavorited);
    setMotion("");
  }, [initialFavorited, questionId]);

  useEffect(() => () => window.clearTimeout(motionTimerRef.current), []);

  const playMotion = (nextMotion) => {
    window.clearTimeout(motionTimerRef.current);
    setMotion("");
    window.requestAnimationFrame(() => setMotion(nextMotion));
    motionTimerRef.current = window.setTimeout(
      () => setMotion(""),
      nextMotion === "added" ? 420 : 210,
    );
  };

  const toggle = async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!user) {
      toast("先登录再收藏");
      return;
    }
    if (busy) return;

    const next = !favorited;
    setBusy(true);
    try {
      const result = next
        ? await api.addFavorite(questionId, user.user_id)
        : await api.removeFavorite(questionId, user.user_id);
      const nowFavorited = !!result.favorited;
      setFavorited(nowFavorited);
      playMotion(nowFavorited ? "added" : "removed");
      toast(next ? "已收藏" : "已取消收藏");
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`favorite-star ${favorited ? "is-on" : ""} ${motion ? `is-just-${motion}` : ""} ${className}`.trim()}
      aria-label={favorited ? "取消收藏" : "收藏题目"}
      aria-pressed={favorited}
      title={favorited ? "取消收藏" : "收藏"}
      disabled={busy}
      onClick={toggle}
    >
      <span className="favorite-star-glyph" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" focusable="false">
          <defs>
            <linearGradient id={gradientId} x1="4" y1="4" x2="20" y2="20" gradientUnits="userSpaceOnUse">
              <stop offset="0" stopColor="#f6c453" />
              <stop offset="1" stopColor="#e8a33d" />
            </linearGradient>
          </defs>
          <path className="favorite-star-outline" d={STAR_PATH} />
          <path
            className="favorite-star-fill"
            d={STAR_PATH}
            fill={`url(#${gradientId})`}
          />
        </svg>
      </span>
    </button>
  );
}
