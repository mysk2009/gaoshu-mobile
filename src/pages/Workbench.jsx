import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import * as api from "../lib/api";
import { useApp } from "../App";
import {
  getAdminToken, getStudentQbankSettings, getSyncSettings, setQbankLastUpdateAt,
  subscribeAdmin,
} from "../lib/store";
import { submitToTeacher } from "../lib/qbankSubmit";
import { navWithTransition } from "../lib/transition";
import { ROLE, roleLabel, roleOf } from "../lib/roles";
import Modal from "../components/Modal";
import ShijieChat from "../components/ShijieChat";

const STUDENT_ACTIONS = [
  {
    to: "/practice/start",
    icon: "practice",
    title: "开始推荐练习",
    desc: "按薄弱知识点组一套题，打开就能做",
    className: "is-primary",
  },
  {
    to: "/bank",
    icon: "bank",
    title: "浏览题库",
    desc: "按章节、难度和题型快速筛选",
  },
  {
    to: "/leaderboard",
    icon: "trophy",
    title: "排行榜",
    desc: "看看每日加权分排名和你的位置",
  },
  {
    to: "/me",
    icon: "profile",
    title: "查看学习档案",
    desc: "掌握度、练习记录与 30 天节奏",
  },
  {
    to: "/books/wrong",
    icon: "repeat",
    title: "复习错题",
    desc: "把还没吃透的题重新练一遍",
  },
];

const TEACHER_ACTIONS = [
  {
    to: "/teacher/publish",
    icon: "publish",
    title: "发布题库",
    desc: "选题、发布到班级，或撤回错误题目",
    className: "is-primary",
  },
  {
    to: "/teacher/class",
    icon: "chart",
    title: "班级看板",
    desc: "查看班级进度、正确率与薄弱知识点",
  },
  {
    to: "/teacher/roster",
    icon: "users",
    title: "学生名单",
    desc: "维护名单，查看每个学生的学习状态",
  },
  {
    to: "/teacher/review",
    icon: "review",
    title: "讲评清单",
    desc: "集中处理学生反馈和需要讲评的题",
  },
];

const ADMIN_ACTIONS = [
  {
    to: "/admin/import",
    icon: "admin",
    title: "题库运营",
    desc: "导入、校对和上架题库内容",
    className: "is-primary",
  },
  {
    to: "/admin/review",
    icon: "review",
    title: "审核队列",
    desc: "处理待审核题目、举报与内容修正",
  },
  {
    to: "/admin/teacher-new",
    icon: "users",
    title: "教师账号",
    desc: "创建教师账号并分配教学权限",
  },
  {
    to: "/admin/token",
    icon: "shield",
    title: "安全设置",
    desc: "管理管理员口令和运营权限",
  },
];

const TOOL_LINKS = [
  { to: "/books/favorite", icon: "star", label: "收藏本" },
  { to: "/books/wrong", icon: "repeat", label: "错题本" },
  { to: "/guide", icon: "help", label: "使用说明" },
  { to: "/settings", icon: "settings", label: "设置" },
];

function QuickIcon({ name }) {
  const paths = {
    practice: <><path d="M5 3.5h10l4 4v13H5z" /><path d="M15 3.5v4h4M8 12h8M8 16h5" /></>,
    bank: <><path d="M4 5.5h6.5a2 2 0 0 1 2 2v11a2.5 2.5 0 0 0-2.5-2.5H4z" /><path d="M20 5.5h-4.5a2 2 0 0 0-2 2v11a2.5 2.5 0 0 1 2.5-2.5H20z" /></>,
    profile: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.5-4 3-6 7-6s6.5 2 7 6" /></>,
    repeat: <><path d="M19 8V5l-3 2H9a5 5 0 0 0-5 5" /><path d="m5 16 3-2h7a5 5 0 0 0 5-5" /><path d="m16 3 3 2-3 2M8 19l-3-2 3-2" /></>,
    trophy: <><path d="M8 4h8v5a4 4 0 0 1-8 0z" /><path d="M8 6H4v2a4 4 0 0 0 4 4M16 6h4v2a4 4 0 0 1-4 4" /><path d="M12 13v4M8.5 20h7M9.5 17h5" /></>,
    publish: <><path d="M4 12 20 5l-4 15-4-6z" /><path d="m12 14 8-9" /></>,
    chart: <><path d="M4 20V10M10 20V4M16 20v-7M22 20H2" /></>,
    users: <><circle cx="9" cy="8" r="3" /><path d="M3 20c.4-4 2.4-6 6-6s5.6 2 6 6M16 5.5a3 3 0 0 1 0 5.8M17 14c2.5.4 3.7 2.4 4 6" /></>,
    review: <><path d="M5 4h14v16H5z" /><path d="m8 12 2 2 5-5M8 17h8" /></>,
    admin: <><path d="M12 3.2 20 6v5.4c0 4.6-3.1 7.8-8 9.4-4.9-1.6-8-4.8-8-9.4V6z" /><path d="M9 12h6M12 9v6" /></>,
    shield: <><path d="M12 3.2 20 6v5.4c0 4.6-3.1 7.8-8 9.4-4.9-1.6-8-4.8-8-9.4V6z" /><path d="m8.5 12 2.2 2.2 4.8-5" /></>,
    star: <path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6-5.4-2.8-5.4 2.8 1-6-4.4-4.3 6.1-.9z" />,
    settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1.02 1.56V21h-4v-.07A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.02H3v-4h.07A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.02-1.56V3h4v.07A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.56 1.02H21v4h-.07A1.7 1.7 0 0 0 19.4 15Z" /></>,
    help: <><circle cx="12" cy="12" r="9" /><path d="M9.8 9a2.4 2.4 0 1 1 3.4 2.2c-.8.4-1.2.9-1.2 1.8M12 17h.01" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name] || paths.profile}
    </svg>
  );
}

function roleCopy(role, user, total, chapters) {
  if (role === ROLE.TEACHER) {
    return {
      kicker: "教师工作台",
      title: `${user?.nickname || "老师"}，今天先处理哪一项？`,
      lead: "发布题库、查看班级进度、处理学生反馈，常用教学任务都在这里。",
    };
  }
  if (role === ROLE.ADMIN) {
    return {
      kicker: "管理员中心",
      title: "系统运营，一处完成",
      lead: "题库导入、审核、教师账号与运营权限均已按管理员身份开放。",
    };
  }
  if (role === ROLE.STUDENT) {
    return {
      kicker: "今日学习",
      title: `你好，${user.nickname}`,
      lead: total
        ? `本地题库已就绪，共 ${total} 道题${chapters ? `、${chapters} 个章节` : ""}。从推荐练习或薄弱点开始。`
        : "正在准备本地题库，马上就能开始。",
    };
  }
  return {
    kicker: "高数练习",
    title: "把会做的题，变成真正掌握的题",
    lead: "离线题库、错题复习和学习档案都在手机里；练习推荐配好 Key 时由 AI 挑题并写明理由，没配 Key 就按掌握度排序。",
  };
}

export default function Workbench() {
  const { user, toast, viewRole } = useApp();
  const nav = useNavigate();
  // 首页跟着顶栏当前视图走：教师视图进工作台，学生视图回学生首页。
  const role = viewRole || roleOf(user);
  const accountRole = roleOf(user);
  const showStudentSelfBank = role === ROLE.STUDENT && accountRole !== ROLE.STUDENT;
  const [submitting, setSubmitting] = useState(false);
  const [submitNote, setSubmitNote] = useState("");
  const [topics, setTopics] = useState(null);
  const [error, setError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [myBankCount, setMyBankCount] = useState(0);
  const [adminActive, setAdminActive] = useState(() => Boolean(getAdminToken()));
  const [qbankChecking, setQbankChecking] = useState(false);
  const [qbankUpdating, setQbankUpdating] = useState(false);
  const [qbankUpdate, setQbankUpdate] = useState(null);
  const sync = getSyncSettings();

  useEffect(() => subscribeAdmin(() => setAdminActive(Boolean(getAdminToken()))), []);

  useEffect(() => {
    let alive = true;
    setError("");
    api.topics()
      .then((data) => { if (alive) setTopics(data); })
      .catch((err) => {
        if (alive) setError(api.friendlyErrorMessage(err, "题库暂时没能载入，请点「重新载入」再试。"));
      });
    return () => { alive = false; };
  }, [reloadTick]);

  useEffect(() => {
    let alive = true;
    if (!showStudentSelfBank) {
      setMyBankCount(0);
      return () => { alive = false; };
    }
    api.mybankQuestions()
      .then((data) => {
        if (alive) setMyBankCount((data.items || []).length);
      })
      .catch(() => {
        if (alive) setMyBankCount(0);
      });
    return () => { alive = false; };
  }, [showStudentSelfBank, user?.user_id]);

  const go = (to) => navWithTransition(nav, to);

  const submit = async () => {
    if (submitting) return;
    setSubmitting(true);
    setSubmitNote("正在提交…");
    const result = await submitToTeacher({ user });
    setSubmitting(false);
    setSubmitNote(result.message);
    toast(result.message);
  };

  const refreshHomeQbankData = async () => {
    const nextTopics = await api.topics().catch(() => null);
    if (nextTopics) setTopics(nextTopics);
    if (showStudentSelfBank) {
      const nextMyBank = await api.mybankQuestions().catch(() => null);
      if (nextMyBank) setMyBankCount((nextMyBank.items || []).length);
    }
    return nextTopics;
  };

  const checkQbankUpdates = async () => {
    if (!user || role !== ROLE.STUDENT || adminActive || qbankChecking || qbankUpdating) return;
    const settings = getStudentQbankSettings();
    if (!settings.configured) {
      toast("先在设置里填写云同步信息");
      return;
    }

    setQbankChecking(true);
    try {
      const info = await api.getQbankUpdateInfo({
        address: settings.address || api.DEFAULT_SYNC_ADDRESS,
        classCode: settings.classCode,
        secret: settings.secret,
      });
      if (!info?.ok) {
        toast("暂时连不上，稍后再试");
        return;
      }
      if (!info.hasUpdate) {
        toast("题库已经是最新");
        return;
      }
      setQbankUpdate({
        info,
        settings: {
          address: settings.address || api.DEFAULT_SYNC_ADDRESS,
          classCode: settings.classCode,
          secret: settings.secret,
        },
      });
    } catch {
      toast("暂时连不上，稍后再试");
    } finally {
      setQbankChecking(false);
    }
  };

  const applyHomeQbankUpdate = async () => {
    if (!qbankUpdate || !user || qbankUpdating) return;
    const { settings } = qbankUpdate;
    setQbankUpdating(true);
    try {
      const result = await api.applyQbankUpdates({
        ...settings,
        userId: user.user_id,
        token: user.token,
      });
      const updated = Number(result.classUpdated || 0) + Number(result.globalUpdated || 0);
      if (!result.ok) {
        toast("暂时连不上，稍后再试");
        return;
      }
      setQbankUpdate(null);
      if (updated > 0 || result.switched) {
        if (result.updatedAt) setQbankLastUpdateAt(result.updatedAt);
        const nextTopics = await refreshHomeQbankData();
        const totalCount = Number(nextTopics?.total ?? topics?.total ?? 0);
        toast(result.switched
          ? `已切换班级，题库共 ${totalCount} 道`
          : `题库已更新 ${updated} 处`);
      } else {
        toast("题库已经是最新");
      }
    } catch {
      toast("暂时连不上，稍后再试");
    } finally {
      setQbankUpdating(false);
    }
  };

  const total = Number(topics?.total || 0);
  const chapters = Array.isArray(topics?.chapters) ? topics.chapters.length : 0;
  const copy = roleCopy(role, user, total, chapters);
  const actions = role === ROLE.TEACHER
    ? TEACHER_ACTIONS
    : role === ROLE.ADMIN
      ? ADMIN_ACTIONS
      : STUDENT_ACTIONS;
  const canCheckQbankUpdates = role === ROLE.STUDENT && !adminActive;
  const qbankUpdateCount = Number(qbankUpdate?.info?.count || 0);
  const qbankUpdateClassCount = Number(qbankUpdate?.info?.classCount || 0);
  const qbankUpdateGlobalCount = Number(qbankUpdate?.info?.globalCount || 0);

  return (
    <>
      <div className={`container wb-page wb-role-${role}`} data-role={role}>
      <section className="wb-app-hero">
        <svg className="wb-hero-art" viewBox="0 0 220 220" fill="none" aria-hidden="true">
          <circle cx="145" cy="82" r="65" stroke="currentColor" strokeWidth="1" opacity=".5" />
          <circle cx="145" cy="82" r="43" stroke="currentColor" strokeWidth="1" opacity=".7" />
          <path d="M-12 166C38 129 76 153 108 123c42-40 77-45 126-16" stroke="currentColor" strokeWidth="1.2" opacity=".55" />
          <path d="M5 200c44-22 83-16 110-42 26-25 55-36 100-27" stroke="currentColor" strokeWidth="1" opacity=".34" />
          <circle cx="145" cy="82" r="4" fill="currentColor" opacity=".8" />
        </svg>
        <div className="wb-app-kicker">
          <span className="wb-status-dot" aria-hidden="true" />
          {copy.kicker}
          {user && <span className="wb-role-badge">{roleLabel(user)}</span>}
        </div>
        <h1>{copy.title}</h1>
        <p>{copy.lead}</p>

        <div className="wb-hero-actions">
          {role === ROLE.TEACHER && (
            <>
              <button type="button" className="wb-hero-primary" onClick={() => go("/teacher/publish")}>
                发布题库 <span aria-hidden="true">→</span>
              </button>
              <button type="button" className="wb-hero-secondary" onClick={() => go("/teacher/class")}>
                查看班级
              </button>
            </>
          )}
          {role === ROLE.ADMIN && (
            <>
              <button type="button" className="wb-hero-primary" onClick={() => go("/admin/import")}>
                进入管理后台 <span aria-hidden="true">→</span>
              </button>
              <button type="button" className="wb-hero-secondary" onClick={() => go("/admin/review")}>
                审核队列
              </button>
            </>
          )}
          {role === ROLE.STUDENT && (
            <>
              <button type="button" className="wb-hero-primary" onClick={() => go("/practice/start")}>
                开始练习 <span aria-hidden="true">→</span>
              </button>
              <button type="button" className="wb-hero-secondary" onClick={() => go("/me")}>
                学习档案
              </button>
            </>
          )}
          {role === ROLE.GUEST && (
            <>
              <button type="button" className="wb-hero-primary" onClick={() => go("/bank")}>
                直接看题库 <span aria-hidden="true">→</span>
              </button>
              <button type="button" className="wb-hero-secondary" onClick={() => go("/login")}>
                登录 / 注册
              </button>
            </>
          )}
        </div>
      </section>

      {error && (
        <div className="wb-inline-alert" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setReloadTick((value) => value + 1)}
          >
            重新载入
          </button>
        </div>
      )}

      {accountRole === ROLE.STUDENT && (
        <div className="wb-account-role-note" role="status">
          <span>当前账号是学生账号。教师账号需要管理员在管理页创建。</span>
          <button type="button" onClick={() => go("/admin")}>去管理员页升级</button>
        </div>
      )}

      {role === ROLE.STUDENT && (
        <section className="wb-study-summary" aria-label="学习概览">
          <div>
            <span>本地题库</span>
            <strong>{total || "—"} <small>道</small></strong>
          </div>
          <div>
            <span>知识章节</span>
            <strong>{chapters || "—"} <small>章</small></strong>
          </div>
          <div>
            <span>云端状态</span>
            <strong className="is-text">{sync?.classCode ? `班级 ${sync.classCode}` : "已离线可用"}</strong>
          </div>
        </section>
      )}

      <section className="wb-action-section">
        <div className="wb-section-head">
          <div>
            <span>快捷入口</span>
            <h2>{role === ROLE.TEACHER ? "教学任务" : role === ROLE.ADMIN ? "运营任务" : "继续学习"}</h2>
          </div>
          <small>一步直达</small>
        </div>
        <div className="wb-action-grid">
          {actions.map((action) => (
            <button
              key={action.title}
              type="button"
              className={`wb-action-card ${action.className || ""}`}
              onClick={() => go(action.to)}
            >
              <span className="wb-action-icon"><QuickIcon name={action.icon} /></span>
              <span className="wb-action-copy">
                <strong>{action.title}</strong>
                <span>{action.desc}</span>
              </span>
              <span className="wb-action-arrow" aria-hidden="true">›</span>
            </button>
          ))}
        </div>
      </section>

      {role === ROLE.STUDENT && (
        <section className="wb-tool-section">
          <div className="wb-section-head">
            <div>
              <span>学习工具</span>
              <h2>随时可用</h2>
            </div>
          </div>
          <div className="wb-tool-grid">
            {TOOL_LINKS.map((item) => (
              <button key={item.to} type="button" onClick={() => go(item.to)}>
                <QuickIcon name={item.icon} />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </section>
      )}

      <section className="wb-utility-row" aria-label="应用工具">
        {canCheckQbankUpdates && (
          <button type="button" onClick={checkQbankUpdates} disabled={qbankChecking || qbankUpdating}>
            {qbankChecking ? "检查中…" : "检查题库更新"}
          </button>
        )}
        {role === ROLE.STUDENT && accountRole === ROLE.STUDENT && (
          <button type="button" onClick={submit} disabled={submitting}>
            {submitting ? "提交中…" : "提交给老师"}
          </button>
        )}
      </section>
      {submitNote && <div className="wb-submit-note" role="status">{submitNote}</div>}
      {showStudentSelfBank && myBankCount > 0 && (
        <button type="button" className="wb-mybank-link" onClick={() => go("/settings?mybank=1")}>
          本机还有 {myBankCount} 道自己导入的题 <span>管理 ›</span>
        </button>
      )}

      {qbankUpdate && (
        <Modal
          title="题库有更新"
          onClose={() => { if (!qbankUpdating) setQbankUpdate(null); }}
          width={420}
        >
          <p className="sm" style={{ marginTop: 0, color: "var(--ink-2)" }}>
            {qbankUpdateCount > 0
              ? <>发现 <strong>{qbankUpdateCount}</strong> 条题库更新。</>
              : "检测到班级题库需要更新。"}
          </p>
          {(qbankUpdateClassCount > 0 || qbankUpdateGlobalCount > 0) && (
            <div className="notice notice-accent">
              {qbankUpdateClassCount > 0 && <div>本班题库：{qbankUpdateClassCount} 条</div>}
              {qbankUpdateGlobalCount > 0 && <div>公共题库：{qbankUpdateGlobalCount} 条</div>}
            </div>
          )}
          <div className="wb-modal-actions">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => setQbankUpdate(null)}
              disabled={qbankUpdating}
            >
              稍后
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={applyHomeQbankUpdate}
              disabled={qbankUpdating}
            >
              {qbankUpdating ? "正在更新…" : "现在更新"}
            </button>
          </div>
        </Modal>
      )}
      </div>
      <ShijieChat />
    </>
  );
}
