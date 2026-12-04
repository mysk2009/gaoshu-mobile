import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { getStudentQbankSettings } from "../lib/store";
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

function maskStudentNo(value) {
  const studentNo = String(value ?? "").trim();
  if (!studentNo) return "—";
  if (studentNo.startsWith("访客-")) return studentNo;
  if (studentNo.length < 6) return studentNo;
  return `${studentNo.slice(0, 3)}***${studentNo.slice(-2)}`;
}

function selfStudentText(value) {
  const studentNo = String(value ?? "").trim();
  return studentNo ? `我（${studentNo.slice(-4)}）` : "我";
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

function MyRankCard({ me, totalStudents, sticky }) {
  return (
    <article
      className={`leaderboard-self-card${sticky ? " is-sticky" : ""}`}
      aria-label="我的排行榜名次"
    >
      <div className="leaderboard-self-main">
        <div>
          <span className="leaderboard-overline">我的名次</span>
          <strong className="leaderboard-self-rank">第 {rankText(me.rank)} 名</strong>
        </div>
        <span className="leaderboard-self-total">
          共 {Number(totalStudents || 0).toLocaleString("zh-CN")} 人
        </span>
      </div>
      <p className="leaderboard-self-stats">
        做题 {doneText(me.done_count)} · 正确率 {accuracyText(me.accuracy)}
        {" · "}平均 {averageSecondsText(me.avg_seconds)}
      </p>
    </article>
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

function LeaderboardRows({ items }) {
  return (
    <div className="leaderboard-list-card">
      <div className="leaderboard-table-head" aria-hidden="true">
        <span>名次</span>
        <span>学号</span>
        <span>做题数</span>
        <span>正确率</span>
        <span>平均用时</span>
        <span>得分</span>
      </div>
      <ol className="leaderboard-list">
        {items.map((item) => {
          const rank = Number(item.rank);
          const rankClass = rank === 1
            ? "is-gold"
            : rank === 2
              ? "is-silver"
              : rank === 3
                ? "is-bronze"
                : "";
          const self = Boolean(item.is_me);
          return (
            <li
              className={`leaderboard-row ${rankClass}${self ? " is-me" : ""}`}
              key={`${rank}-${item.student_no || "unknown"}`}
              data-rank={rank || ""}
              data-me={self ? "true" : undefined}
            >
              <RankBadge rank={item.rank} rankClass={rankClass} />
              <strong
                className={`leaderboard-student${String(item.student_no || "").startsWith("访客-") ? " is-guest" : ""}`}
              >
                {self ? selfStudentText(item.student_no) : maskStudentNo(item.student_no)}
              </strong>
              <span className="leaderboard-stat num">{doneText(item.done_count)}</span>
              <span className="leaderboard-stat num">{accuracyText(item.accuracy)}</span>
              <span className="leaderboard-stat num">{averageSecondsText(item.avg_seconds)}</span>
              <span className="leaderboard-score num">{scoreText(item.score)}</span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

export default function Leaderboard() {
  const [settings] = useState(() => getStudentQbankSettings());
  const [requestKey, setRequestKey] = useState(0);
  const [view, setView] = useState({
    status: "loading",
    data: null,
  });

  useEffect(() => {
    let alive = true;
    setView({ status: "loading", data: null });
    api.leaderboard(settings.classCode, settings.studentNo)
      .then((data) => {
        if (!alive) return;
        const items = Array.isArray(data?.items) ? data.items : [];
        if (!data?.snapshot_date || items.length === 0) {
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
  }, [settings.classCode, settings.studentNo, requestKey]);

  const data = view.status === "ready" || view.status === "empty" ? view.data : null;
  const items = Array.isArray(data?.items) ? data.items : [];
  const me = data?.me || null;
  const totalStudents = Number(data?.total_students || 0);
  const meInItems = items.some((item) => item.is_me);
  const stickyMine = Boolean(me && (Number(me.rank) > 20 || !meInItems));
  const showMyRank = Boolean(settings.studentNo && me);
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
        <>
          {showMyRank && <MyRankCard me={me} totalStudents={totalStudents} sticky={stickyMine} />}
          <LeaderboardRows items={items} />
        </>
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
