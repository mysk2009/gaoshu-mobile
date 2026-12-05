import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { useApp } from "../App";
import { getStudentQbankSettings, getSyncDeviceUuid } from "../lib/store";
import "../styles/leaderboard.css";

const ALGORITHM_COPY =
  "按加权分排序：难题做对得分高，做错扣少量分，同一道题只算最后一次";
const RANKING_RULES = [
  "一、答对的题按难度计分：L0 每题 1 分，每高一个难度多 0.25 分，L5 每题 2.25 分。",
  "二、做题面也算分：做过的每道题加 0.2 分。",
  "三、正确率越高，加分越多。",
  "四、分数相同时，平均用时越短排得越前。",
  "五、只有把作答提交给老师之后才会进榜；榜上只显示昵称，不显示学号。",
];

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

function scopeText(scope) {
  return scope === "class" ? "本班排行榜" : "全站排行榜";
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

function LeaderboardRow({ item, index, inlineSelf = false }) {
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
      className={`leaderboard-row ${rankClass}${self ? " is-me" : ""}${inlineSelf ? " is-inline-self" : ""}`}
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
  const showSelfPanel = Boolean(me) && !isTeacher;
  const showOutOfTop = showSelfPanel && !meInTop;

  return (
    <div className={`leaderboard-results${showSelfPanel ? " has-self" : ""}`}>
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
        {showOutOfTop && (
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
            <LeaderboardRow item={{ ...me, is_me: true }} index={top.length} inlineSelf />
          </>
        )}
      </ol>
    </div>
    {showSelfPanel && (
      <aside className="leaderboard-self-card leaderboard-self-panel" aria-label="我的名次">
        <span className="leaderboard-self-eyebrow">我的名次</span>
        <div className="leaderboard-self-main">
          <div>
            <div className="leaderboard-self-rank num">{rankText(me.rank)}</div>
            <div className="leaderboard-self-identity">
              <strong className="leaderboard-self-name">{displayNameText(me.display_name)}</strong>
            </div>
          </div>
          <div className="leaderboard-self-total">
            <span>得分</span>
            <strong className="num">{scoreText(me.score)}</strong>
          </div>
        </div>
        <p className="leaderboard-self-stats">
          做题 {doneText(me.done_count)} 道 · 正确率 {accuracyText(me.accuracy)}
          {" · "}平均用时 {averageSecondsText(me.avg_seconds)}
        </p>
      </aside>
    )}
    </div>
  );
}

export default function Leaderboard() {
  const { user } = useApp();
  const syncCfg = getStudentQbankSettings();
  const classCode = syncCfg.classCode || "";
  const [scope, setScope] = useState(classCode ? "class" : "global");
  const [rulesOpen, setRulesOpen] = useState(false);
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
    api.leaderboard(scope === "class" ? classCode : "", deviceUuid)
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
  }, [classCode, deviceUuid, requestKey, scope]);

  const data = view.status === "ready" || view.status === "empty" ? view.data : null;
  const items = Array.isArray(data?.items) ? data.items : [];
  const me = data?.me || items.find((item) => item.is_me === true) || null;
  const isTeacher = user?.role === "teacher" || user?.role === "admin";
  const currentScopeText = scopeText(scope);

  return (
    <div
      className="container leaderboard-page"
      data-status={view.status}
      data-scope={scope}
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

      <div
        className="lb-scope-row"
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 8,
          marginTop: 14,
        }}
      >
        <button
          type="button"
          className={`chip ${scope === "global" ? "on" : ""}`}
          onClick={() => setScope("global")}
        >
          全站榜
        </button>
        <button
          type="button"
          className={`chip ${scope === "class" ? "on" : ""}`}
          onClick={() => setScope("class")}
          disabled={!classCode}
        >
          本班榜
        </button>
        <button
          type="button"
          className="lb-help"
          aria-label="排名规则说明"
          aria-expanded={rulesOpen}
          aria-controls="leaderboard-rules"
          onClick={() => setRulesOpen((open) => !open)}
          style={{
            display: "grid",
            width: 40,
            height: 40,
            flex: "0 0 40px",
            padding: 0,
            placeItems: "center",
            border: "1px solid var(--app-line)",
            borderRadius: "50%",
            color: "var(--app-ink-2, var(--ink-2))",
            background: "var(--app-card)",
            fontSize: 16,
            fontWeight: 750,
          }}
        >
          ?
        </button>
      </div>

      {!classCode && (
        <p
          className="lb-scope-hint"
          style={{
            margin: "7px 0 0",
            color: "var(--app-ink-3, var(--ink-3))",
            fontSize: 12,
            lineHeight: 1.55,
          }}
        >
          填了班级口令才能看本班榜
        </p>
      )}

      {rulesOpen && (
        <section
          id="leaderboard-rules"
          className="lb-rules"
          aria-label="排名规则说明"
          style={{
            marginTop: 12,
            padding: "14px 16px",
            border: "1px solid var(--app-line)",
            borderRadius: 14,
            color: "var(--app-ink-2, var(--ink-2))",
            background: "var(--app-card)",
            boxShadow: "var(--shadow-card, var(--shadow))",
          }}
        >
          <strong style={{ color: "var(--app-ink, var(--ink))", fontSize: 14 }}>怎么算分</strong>
          {RANKING_RULES.map((rule) => (
            <p
              key={rule}
              style={{
                margin: "7px 0 0",
                fontSize: 12,
                lineHeight: 1.65,
              }}
            >
              {rule}
            </p>
          ))}
        </section>
      )}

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
