import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { useApp } from "../App";
import { getStudentQbankSettings, getSyncDeviceUuid } from "../lib/store";
import "../styles/leaderboard.css";

const ALGORITHM_COPY =
  "按加权分排序：难题做对得分高，做错扣少量分，同一道题只算最后一次";

function finiteNumber(value) {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function doneText(value) {
  const number = finiteNumber(value);
  return number === null ? "—" : String(Math.max(0, Math.round(number)));
}

function accuracyText(value) {
  const number = finiteNumber(value);
  if (number === null) return "—";
  const percent = Math.max(0, Math.min(100, Math.round(number * 100)));
  return `${percent}%`;
}

function averageSecondsText(value) {
  const number = finiteNumber(value);
  if (number === null) return "—";
  return `${Number.isInteger(number) ? number : number.toFixed(1)}s`;
}

function scoreText(value) {
  const number = finiteNumber(value);
  return number === null ? "—" : number.toFixed(1);
}

function rankText(value) {
  const number = finiteNumber(value);
  return number === null ? "—" : String(Math.max(1, Math.round(number)));
}

function displayNameText(value) {
  const displayName = String(value ?? "");
  return displayName || "—";
}

function scopeText(data, localClassCode) {
  const scope = String(data?.scope || "").trim().toLowerCase();
  if (scope === "global") return "全站排行榜";
  if (scope === "class") {
    const classCode = String(data?.class_code || localClassCode || "").trim().toUpperCase();
    return classCode ? `本班排行榜 · ${classCode}` : "本班排行榜";
  }
  return "排行榜";
}

function TrophyIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 4h8v5a4 4 0 0 1-8 0z" />
      <path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4" />
      <path d="M12 13v4M8.5 20h7M9.5 17h5" />
    </svg>
  );
}

function RankBadge({ rank, rankClass }) {
  return (
    <span className={`leaderboard-rank ${rankClass}`} aria-label={`第 ${rankText(rank)} 名`}>
      {rankText(rank)}
    </span>
  );
}

function LoadingList() {
  return (
    <div className="leaderboard-skeleton" aria-label="排行榜加载中" aria-busy="true">
      <div className="leaderboard-skeleton-head" />
      {Array.from({ length: 4 }, (_, index) => (
        <div className="leaderboard-skeleton-row" key={index}>
          <span className="leaderboard-skeleton-badge" />
          <span className="leaderboard-skeleton-name" />
          <span />
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

function LeaderboardRow({ item, index }) {
  const rank = Number(item.rank);
  const rankClass = rank === 1
    ? "is-gold"
    : rank === 2
      ? "is-silver"
      : rank === 3
        ? "is-bronze"
        : "";
  const self = item.is_me === true;
  const displayName = displayNameText(item.display_name);
  return (
    <li
      className={`leaderboard-row ${rankClass}${self ? " is-me" : ""}`}
      key={`${rank}-${displayName}-${index}`}
      data-rank={rank || ""}
      data-me={self ? "true" : undefined}
    >
      <RankBadge rank={item.rank} rankClass={rankClass} />
      <strong className="leaderboard-student" title={displayName}>
        {displayName}
        {self && (
          <span style={{
            marginLeft: 6, padding: "1px 5px", borderRadius: 4,
            background: "var(--app-accent, var(--accent))", color: "#fff",
            fontSize: 10, fontWeight: 700,
          }}>我</span>
        )}
      </strong>
      <span className="leaderboard-stat num">{doneText(item.done_count)}</span>
      <span className="leaderboard-stat num">{accuracyText(item.accuracy)}</span>
      <span className="leaderboard-stat num">{averageSecondsText(item.avg_seconds)}</span>
      <span className="leaderboard-score num">{scoreText(item.score)}</span>
    </li>
  );
}

function LeaderboardRows({ items, me, isTeacher }) {
  const top = items.slice(0, 10);
  const meInTop = Boolean(me) && top.some((item) => (
    item.is_me === true ||
    (
      Number.isFinite(Number(item.rank)) &&
      Number.isFinite(Number(me.rank)) &&
      Number(item.rank) === Number(me.rank)
    )
  ));
  const showMine = Boolean(me) && !meInTop && !isTeacher;

  return (
    <div className="leaderboard-list-card">
      <div className="leaderboard-table-head" aria-hidden="true">
        <span>名次</span>
        <span>昵称</span>
        <span>做题数</span>
        <span>正确率</span>
        <span>平均用时</span>
        <span>得分</span>
      </div>
      <ol className="leaderboard-list">
        {top.map((item, index) => (
          <LeaderboardRow key={`${item.rank}-${item.display_name}-${index}`} item={item} index={index} />
        ))}
        {showMine && (
          <>
            <li
              className="leaderboard-gap-row"
              aria-hidden="true"
              style={{
                display: "grid", minHeight: 30, placeItems: "center",
                borderBottom: "1px solid var(--app-line)",
                color: "var(--app-ink-3, var(--ink-3))", letterSpacing: 3,
              }}
            >
              ···
            </li>
            <LeaderboardRow item={{ ...me, is_me: true }} index={top.length} />
          </>
        )}
      </ol>
    </div>
  );
}

export default function Leaderboard() {
  const { user } = useApp();
  const [settings] = useState(() => getStudentQbankSettings());
  const [deviceUuid] = useState(() => {
    try {
      return getSyncDeviceUuid();
    } catch (error) {
      return "";
    }
  });
  const [requestKey, setRequestKey] = useState(0);
  const [view, setView] = useState({
    status: "loading",
    data: null,
  });

  useEffect(() => {
    let alive = true;
    setView({ status: "loading", data: null });
    api.leaderboard(settings.classCode, deviceUuid)
      .then((data) => {
        if (!alive) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        if (items.length === 0) {
          setView({ status: "empty", data });
          return;
        }
        setView({ status: "ready", data });
      })
      .catch((error) => {
        if (!alive) return;
        setView({ status: "error", data: null });
      });
    return () => { alive = false; };
  }, [settings.classCode, deviceUuid, requestKey]);

  const data = view.status === "ready" || view.status === "empty" ? view.data : null;
  const items = Array.isArray(data?.items) ? data.items : [];
  const me = data?.me || items.find((item) => item.is_me === true) || null;
  const isTeacher = user?.role === "teacher" || user?.role === "admin";
  const currentScopeText = view.status === "loading"
    ? "正在确认榜单范围…"
    : scopeText(data, settings.classCode);

  return (
    <div
      className="container leaderboard-page"
      data-status={view.status}
      data-scope={data?.scope || ""}
    >
      <header className="leaderboard-heading">
        <span className="leaderboard-trophy"><TrophyIcon /></span>
        <div className="leaderboard-heading-copy">
          <span className="leaderboard-overline">每日学习榜</span>
          <h1>排行榜</h1>
          <p className="leaderboard-scope" aria-live="polite">{currentScopeText}</p>
          <p>{ALGORITHM_COPY}</p>
        </div>
      </header>

      {view.status === "loading" && <LoadingList />}

      {view.status === "ready" && (
        <LeaderboardRows items={items} me={me} isTeacher={isTeacher} />
      )}

      {view.status === "empty" && (
        <section className="leaderboard-state" role="status">
          <TrophyIcon />
          <strong>排行榜还没生成，明天来看</strong>
        </section>
      )}

      {view.status === "error" && (
        <section className="leaderboard-state is-error" role="alert">
          <TrophyIcon />
          <strong>排行榜暂时拿不到，稍后再试</strong>
          <button type="button" className="btn btn-primary" onClick={() => setRequestKey((key) => key + 1)}>
            重试
          </button>
        </section>
      )}
    </div>
  );
}
