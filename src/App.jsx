import React, {
  createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState,
} from "react";
import { NavLink, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import Bank from "./pages/Bank";
import Workbench from "./pages/Workbench";
import Practice from "./pages/Practice";
import ExamYearPage from "./pages/ExamYearPage";
import Diagnostic from "./pages/Diagnostic";
import Profile from "./pages/Profile";
import Leaderboard from "./pages/Leaderboard";
import StudyBooks from "./pages/StudyBooks";
import SettingsPage from "./pages/Settings";
import Login from "./pages/Login";
import About from "./pages/About";
import Guide from "./pages/Guide";
import Teacher from "./pages/Teacher";
import AdminImport from "./pages/AdminImport";
import AdminPublish from "./pages/AdminPublish";
import AdminReview from "./pages/AdminReview";
import AdminToken from "./pages/AdminToken";
import AdminTeacherNew from "./pages/AdminTeacherNew";
import AdminUsers from "./pages/AdminUsers";
import AdminQuestionNew from "./pages/AdminQuestionNew";
import Modal from "./components/Modal";
import AdminGate from "./components/AdminGate";
import SeedBanner from "./components/SeedBanner";
import OverlapAudit from "./components/OverlapAudit";
import VisionModelSettings from "./components/VisionModelSettings";
import CustomBackgroundLayer from "./components/CustomBackgroundLayer";
import * as api from "./lib/api";
import {
  getUser, setUser, clearUser, setAdminToken, getAdminToken, subscribeAdmin, trackPath,
  getLearnerUserId,
  getSyncSettings, setSyncSettings, getCloudBoardCreds, setCloudBoardCreds,
  getViewRole, setViewRole as setStoredViewRole,
} from "./lib/store";
import { submitToTeacher } from "./lib/qbankSubmit";
import { useQbankAutoRefresh } from "./lib/useQbankAutoRefresh";
import { bindGlobal, isOn, setOn as setSoundOn } from "./lib/sound";
import { MOBILE_APP_VERSION, openFeedback } from "./lib/feedback";
import {
  ROLE, roleLabel, roleOf, canEnterTeacherView, defaultViewRole, resolveViewRole,
} from "./lib/roles";
import "./styles/seed.css";

function Settings() {
  return (
    <>
      <SettingsPage />
      <div className="container-narrow">
        <VisionModelSettings />
      </div>
    </>
  );
}

const DISCLAIMER_KEY = "gs_disclaimer_ok";
const DISCLAIMER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOCAL_ENTRY = "http://127.0.0.1:8000";
const FLOATING_BOTTOM_SELECTOR = [
  "[data-floating-bottom]",
  ".practice-bottom-actions",
  ".scratchpad-fab",
  ".shijie-entry",
  ".auto-dismiss-status",
  ".toast",
  "#gaoshu-sw-update-notice",
].join(",");
const FLOATING_FOOTER_GAP = 8;
let disclaimerAcknowledgedThisSession = false;
let disclaimerStorageUnavailable = false;

function shouldShowDisclaimer() {
  if (disclaimerStorageUnavailable) return !disclaimerAcknowledgedThisSession;
  try {
    const savedAt = localStorage.getItem(DISCLAIMER_KEY);
    const acknowledgedAt = Date.parse(savedAt || "");
    const age = Date.now() - acknowledgedAt;
    return !(Number.isFinite(acknowledgedAt) && age >= 0 && age < DISCLAIMER_TTL_MS);
  } catch (e) {
    disclaimerStorageUnavailable = true;
    return !disclaimerAcknowledgedThisSession;
  }
}

// 顶栏「更多」里的全部功能入口
const NAV_LINKS = [
  { to: "/bank", icon: "📚", label: "题库", end: true },
  { to: "/practice/start", icon: "✏️", label: "练习单" },
  { to: "/me", icon: "📈", label: "我的档案" },
  { to: "/books/wrong", icon: "🔁", label: "错题本" },
  { to: "/books/favorite", icon: "⭐", label: "收藏本" },
  { to: "/guide", icon: "❓", label: "使用说明" },
];

const Ctx = createContext(null);
export const useApp = () => useContext(Ctx);

const DOCK_ICONS = {
  home: (
    <>
      <path d="M3.5 10.5 12 3.5l8.5 7" />
      <path d="M5.5 9.5v10h13v-10M9.5 19.5v-6h5v6" />
    </>
  ),
  bank: (
    <>
      <path d="M4 5.5h6.5a2 2 0 0 1 2 2v11a2.5 2.5 0 0 0-2.5-2.5H4z" />
      <path d="M20 5.5h-4.5a2 2 0 0 0-2 2v11a2.5 2.5 0 0 1 2.5-2.5H20z" />
    </>
  ),
  practice: (
    <>
      <path d="M5 3.5h10l4 4v13H5z" />
      <path d="M15 3.5v4h4M8 12h8M8 16h5" />
      <path d="m16.2 17.2 1.2 1.2 2.2-2.5" />
    </>
  ),
  profile: (
    <>
      <circle cx="12" cy="8" r="3.5" />
      <path d="M5 20c.5-4 3-6 7-6s6.5 2 7 6" />
    </>
  ),
  teacher: (
    <>
      <path d="m3 9 9-4 9 4-9 4z" />
      <path d="M7 11.2V16c2.5 2 7.5 2 10 0v-4.8M21 9v5" />
    </>
  ),
  admin: (
    <>
      <path d="M12 3.2 20 6v5.4c0 4.6-3.1 7.8-8 9.4-4.9-1.6-8-4.8-8-9.4V6z" />
      <path d="M9 12h6M12 9v6" />
    </>
  ),
};

function DockIcon({ name }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {DOCK_ICONS[name]}
    </svg>
  );
}

function navigateWithMotion(event, to, navigate) {
  if (
    event.defaultPrevented
    || event.button !== 0
    || event.metaKey
    || event.ctrlKey
    || event.shiftKey
    || event.altKey
  ) {
    return;
  }

  const destination = new URL(to, window.location.href);
  if (destination.pathname === window.location.pathname && destination.search === window.location.search) {
    return;
  }

  event.preventDefault();
  navigate(to);
}

function RootRedirect() {
  const nav = useNavigate();

  useEffect(() => {
    // 给退出流程一个渲染周期完成状态同步，再统一进入 /home。
    const timer = window.setTimeout(() => {
      nav("/home", { replace: true });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [nav]);

  return <div className="loading" role="status">正在返回首页…</div>;
}

function MobileDock({ user, viewRole }) {
  const location = useLocation();
  const navigate = useNavigate();
  const role = viewRole || roleOf(user);
  const items = role === ROLE.TEACHER
    ? [
        { to: "/home", icon: "home", label: "首页", end: true },
        { to: "/bank", icon: "bank", label: "题库" },
        { to: "/teacher", icon: "teacher", label: "教学" },
        { to: "/me", icon: "profile", label: "我的" },
      ]
    : role === ROLE.ADMIN
      ? [
          { to: "/home", icon: "home", label: "首页", end: true },
          { to: "/bank", icon: "bank", label: "题库" },
          { to: "/admin/import", icon: "admin", label: "管理" },
          { to: "/me", icon: "profile", label: "我的" },
        ]
      : [
          { to: "/home", icon: "home", label: "首页", end: true },
          { to: "/bank", icon: "bank", label: "题库" },
          { to: "/practice/start", icon: "practice", label: "练习" },
        { to: user ? "/me" : "/login", icon: "profile", label: user ? "我的" : "登录" },
      ];
  const activeIndex = items.findIndex((item) => (
    item.end
      ? location.pathname === item.to
      : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
  ));

  return (
    <nav
      className="mobile-dock"
      aria-label="手机端主导航"
      data-page-chrome="bottom"
      style={{
        "--dock-count": Math.max(1, items.length),
        "--dock-index": Math.max(0, activeIndex),
        "--dock-active": activeIndex >= 0 ? 1 : 0,
      }}
    >
      <span className="mobile-dock-indicator" aria-hidden="true"><i /></span>
      {items.map((item) => (
        <NavLink
          key={item.label}
          to={item.to}
          end={item.end}
          className="mobile-dock-link"
          onClick={(event) => navigateWithMotion(event, item.to, navigate)}
        >
          <DockIcon name={item.icon} />
          <span>{item.label}</span>
        </NavLink>
      ))}
    </nav>
  );
}

function Header({
  user, viewRole, authReady, soundOn, onToggleSound, onSwitchViewRole,
}) {
  const loc = useLocation();
  const navigate = useNavigate();
  const isTeacher = viewRole === ROLE.TEACHER;
  const [navOpen, setNavOpen] = useState(false);
  const navMoreRef = useRef(null);

  useEffect(() => { setNavOpen(false); }, [loc.pathname]);

  useEffect(() => {
    if (!navOpen) return undefined;
    const onDown = (ev) => {
      if (navMoreRef.current && !navMoreRef.current.contains(ev.target)) setNavOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [navOpen]);

  return (
    <header className="masthead" data-page-chrome="top">
      <div className="masthead-inner">
        <NavLink
          to="/home"
          className="brand"
          title="回首页"
          onClick={(event) => navigateWithMotion(event, "/home", navigate)}
        >
          <span className="brand-mark" aria-hidden="true">∫</span>
          <span className="brand-name">
            <span className="brand-name-wide">大学数学学科题目推荐系统</span>
            <span className="brand-name-compact">高数题库</span>
          </span>
          <span className="brand-sub">同济八版 · 上册</span>
        </NavLink>
        <nav className="nav">
          <NavLink
            to="/home"
            className={({ isActive }) => (isActive ? "active" : "")}
            onClick={(event) => navigateWithMotion(event, "/home", navigate)}
          >
            首页
          </NavLink>
          <div className="nav-more" ref={navMoreRef}>
            <button
              type="button"
              className={"nav-more-btn" + (navOpen ? " open" : "")}
              onClick={() => setNavOpen((v) => !v)}
              aria-expanded={navOpen}
              aria-haspopup="menu"
            >
              更多
              <span className="nav-caret" aria-hidden="true">▾</span>
            </button>
            {navOpen && (
              <div className="nav-dropdown" role="menu">
                {NAV_LINKS.map((link) => (
                  <NavLink
                    key={link.to}
                    to={link.to}
                    end={link.end}
                    role="menuitem"
                    className={({ isActive }) => (isActive ? "active" : "")}
                    onClick={(event) => {
                      setNavOpen(false);
                      navigateWithMotion(event, link.to, navigate);
                    }}
                  >
                    <span aria-hidden="true">{link.icon}</span>
                    {link.label}
                  </NavLink>
                ))}
              </div>
            )}
          </div>
        </nav>
        <div className="masthead-actions">
          <div className="header-role-switch" role="group" aria-label="学生、老师和运营入口">
            <NavLink
              to="/home"
              className={viewRole === ROLE.STUDENT ? "is-active" : ""}
              aria-current={viewRole === ROLE.STUDENT ? "page" : undefined}
              onClick={(event) => {
                onSwitchViewRole(ROLE.STUDENT);
                navigateWithMotion(event, "/home", navigate);
              }}
            >
              学生
            </NavLink>
            <NavLink
              to="/home"
              className={viewRole === ROLE.TEACHER ? "is-active" : ""}
              aria-current={viewRole === ROLE.TEACHER ? "page" : undefined}
              title={canEnterTeacherView(user) ? "切换到教师界面" : "当前账号不是教师"}
              onClick={(event) => {
                if (!onSwitchViewRole(ROLE.TEACHER)) event.preventDefault();
                else navigateWithMotion(event, "/home", navigate);
              }}
            >
              老师
            </NavLink>
            <NavLink
              to="/admin"
              className={({ isActive }) => `header-admin-entry${isActive ? " is-active" : ""}`}
              aria-label="运营入口"
              title="运营入口：管理员功能需要管理员口令"
              onClick={(event) => navigateWithMotion(event, "/admin", navigate)}
            >
              运营
            </NavLink>
          </div>
          {!authReady ? (
            <span className="btn btn-sm btn-quiet auth-action" aria-live="polite">正在恢复…</span>
          ) : user ? (
            <NavLink
              to="/me"
              className="btn btn-sm btn-quiet auth-action"
              onClick={(event) => navigateWithMotion(event, "/me", navigate)}
            >
              <span className="header-role">{roleLabel(user)}</span>
              <span className="header-user-name">{user.nickname}</span>
            </NavLink>
          ) : (
            <NavLink
              to="/login"
              className="btn btn-sm btn-quiet auth-action"
              aria-label="登录 / 注册"
              onClick={(event) => navigateWithMotion(event, "/login", navigate)}
            >
              <span className="auth-label-wide">登录 / 注册</span>
              <span className="auth-label-compact">登录</span>
            </NavLink>
          )}
          <button
            type="button"
            className="topbar-feedback"
            aria-label="反馈建议"
            onClick={() => openFeedback(isTeacher ? "teacher" : "student", { version: MOBILE_APP_VERSION, page: loc.pathname })}
          >
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none"
              stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <path d="M3.5 6.5 12 13l8.5-6.5" />
            </svg>
            <span className="topbar-feedback-label">反馈</span>
          </button>
          <NavLink
            to="/settings"
            className={({ isActive }) => `header-settings-link${isActive ? " active" : ""}`}
            aria-label="设置"
            title="设置"
            onClick={(event) => navigateWithMotion(event, "/settings", navigate)}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"
              strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06-2.83 2.83-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1.02 1.56V21h-4v-.07A1.7 1.7 0 0 0 9 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06-2.83-2.83.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.56-1.02H3v-4h.07A1.7 1.7 0 0 0 4.6 9a1.7 1.7 0 0 0-.34-1.88l-.06-.06 2.83-2.83.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1.02-1.56V3h4v.07A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06 2.83 2.83-.06.06A1.7 1.7 0 0 0 19.4 9a1.7 1.7 0 0 0 1.56 1.02H21v4h-.07A1.7 1.7 0 0 0 19.4 15Z" />
            </svg>
            <span>设置</span>
          </NavLink>
          <button
            type="button"
            className="sound-toggle"
            onClick={onToggleSound}
            aria-label={soundOn ? "关闭音效" : "开启音效"}
            aria-pressed={soundOn}
            title="音效"
          >
            <span aria-hidden="true">{soundOn ? "🔊" : "🔇"}</span>
          </button>
        </div>
      </div>
    </header>
  );
}

export default function App() {
  const [authExpired, setAuthExpired] = useState(false);
  const [toastMsg, setToastMsg] = useState("");
  const loggingOut = useRef(false);
  const [adminOpen, setAdminOpen] = useState(false);
  const [adminOn, setAdminOn] = useState(!!getAdminToken());
  const [adminErr, setAdminErr] = useState("");
  const [adminBusy, setAdminBusy] = useState(false);
  const [seedStatus, setSeedStatus] = useState(null);
  const [seedRetryBusy, setSeedRetryBusy] = useState(false);
  const [seedPollKey, setSeedPollKey] = useState(0);
  const [soundOn, setSoundOnState] = useState(isOn());
  const [footerTeamOpen, setFooterTeamOpen] = useState(false);
  const seedDoneToastShown = useRef(false);

  const unlockAdmin = async (t) => {
    const tok = (t || "").trim();
    if (!tok) { setAdminErr("先把口令填上"); return; }
    setAdminBusy(true); setAdminErr("");
    try {
      await api.adminQueue(tok);          // 打一次只读接口验口令，口令错就进不去
      setAdminToken(tok);
      setAdminOn(true);
      setAdminInput("");
      setAdminErr("");
      setAdminOpen(false);
      nav("/admin");
      toast("管理员模式已开");
    } catch (e) {
      setAdminErr(e && e.message ? e.message : "口令不对");
    } finally {
      setAdminBusy(false);
    }
  };
  const [user, setU] = useState(getUser());
  // 视图角色和账号角色分开：账号角色来自登录接口，视图角色只是「现在看哪一版界面」。
  const [viewRole, setViewRoleState] = useState(
    () => resolveViewRole(getUser(), getViewRole()),
  );
  const [authReady, setAuthReady] = useState(() => Boolean(getUser()));
  const [welcome, setWelcome] = useState(() => shouldShowDisclaimer());
  const [adminInput, setAdminInput] = useState("");
  const nav = useNavigate();
  const loc = useLocation();

  useLayoutEffect(() => {
    const root = document.documentElement;
    const mobile = window.matchMedia("(max-width: 820px)");
    let frame = 0;
    let appliedLift = 0;

    const applyLift = (nextLift) => {
      const normalized = Math.round(Math.max(0, nextLift) * 1000) / 1000;
      if (normalized === appliedLift) return;
      appliedLift = normalized;
      root.style.setProperty("--floating-anchor-lift", `${normalized}px`);
    };

    const update = () => {
      frame = 0;
      if (!mobile.matches) {
        applyLift(0);
        return;
      }

      const footer = document.querySelector(".footer");
      if (!footer) {
        applyLift(0);
        return;
      }

      const footerTop = footer.getBoundingClientRect().top;
      let nextLift = 0;
      document.querySelectorAll(FLOATING_BOTTOM_SELECTOR).forEach((element) => {
        if (getComputedStyle(element).position !== "fixed") return;
        const rect = element.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;
        const baseBottom = rect.bottom + appliedLift;
        nextLift = Math.max(
          nextLift,
          baseBottom - (footerTop - FLOATING_FOOTER_GAP),
        );
      });
      applyLift(nextLift);
    };

    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(update);
    };

    root.style.setProperty("--floating-anchor-lift", "0px");
    appliedLift = 0;
    update();

    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    const resize = new ResizeObserver(schedule);
    const footer = document.querySelector(".footer");
    if (footer) resize.observe(footer);
    resize.observe(document.body);

    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule, { passive: true });
    window.visualViewport?.addEventListener("resize", schedule);
    mobile.addEventListener?.("change", schedule);
    document.fonts?.ready.then(schedule).catch(() => {});

    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      mutations.disconnect();
      resize.disconnect();
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
      window.visualViewport?.removeEventListener("resize", schedule);
      mobile.removeEventListener?.("change", schedule);
      root.style.setProperty("--floating-anchor-lift", "0px");
    };
  }, [loc.pathname]);

  useEffect(() => {
    const KEY = "gaoshu.autoUploadDate";
    const today = new Date().toISOString().slice(0, 10);
    try {
      if (localStorage.getItem(KEY) === today) return undefined;
    } catch (e) {
      /* 隐私模式下无法读取日期，仍按本次打开尝试一次 */
    }
    const timer = window.setTimeout(async () => {
      if (!user) return;
      try {
        const res = await submitToTeacher({ user });
        if (res?.ok) localStorage.setItem(KEY, today);
      } catch (e) {
        /* 启动自动上传静默失败，不打扰界面 */
      }
    }, 9000);
    return () => window.clearTimeout(timer);
  }, [user]);

  useLayoutEffect(() => {
    const header = document.querySelector(".masthead");
    const dock = document.querySelector(".mobile-dock");
    const mobileQuery = window.matchMedia("(max-width: 820px)");
    let frame = 0;

    const sync = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(() => {
        const mobile = mobileQuery.matches;
        const headerHeight = mobile
          ? Math.ceil(header?.getBoundingClientRect().height || 0)
          : 0;
        const dockHeight = mobile
          ? Math.ceil(dock?.getBoundingClientRect().height || 0)
          : 0;
        document.documentElement.style.setProperty(
          "--gs-fixed-header-height",
          `${headerHeight}px`,
        );
        document.documentElement.style.setProperty(
          "--gs-mobile-dock-height",
          `${dockHeight}px`,
        );
        document.documentElement.classList.toggle("gs-mobile-fixed-header", mobile);
        if (header) {
          if (mobile) header.dataset.fixedInViewport = "true";
          else delete header.dataset.fixedInViewport;
        }
      });
    };

    const observer = typeof ResizeObserver === "function" && header
      ? new ResizeObserver(sync)
      : null;
    observer?.observe(header);
    if (dock) observer?.observe(dock);
    window.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("resize", sync);
    mobileQuery.addEventListener?.("change", sync);
    sync();

    return () => {
      window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", sync);
      window.visualViewport?.removeEventListener("resize", sync);
      mobileQuery.removeEventListener?.("change", sync);
    };
  }, []);

  const clientStateSnapshot = useCallback((nextUser) => ({
    user: nextUser ?? null,
    sync_settings: getSyncSettings(),
    cloud_board: getCloudBoardCreds(),
  }), []);

  const backupClientState = useCallback((nextUser) => (
    api.saveClientState(clientStateSnapshot(nextUser)).catch(() => {})
  ), [clientStateSnapshot]);

  // A browser/profile with an empty localStorage can recover from the
  // per-user JSON backup before any page starts fetching data.
  useEffect(() => {
    let alive = true;
    const current = getUser();
    if (current) {
      setAuthReady(true);
      backupClientState(current);
      return () => { alive = false; };
    }
    api.getClientState()
      .then((state) => {
        if (!alive) return;
        if (state?.sync_settings) setSyncSettings(state.sync_settings);
        if (state?.cloud_board) setCloudBoardCreds(state.cloud_board);
        const restoredUser = state?.user || null;
        if (restoredUser) setUser(restoredUser);
        setU(restoredUser);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setAuthReady(true);
      });
    return () => { alive = false; };
  }, [backupClientState]);

  // 每次换 token（登录、刷新后恢复、跨标签同步）都以 /api/auth/me 返回的
  // 角色为准，不信任本机缓存的 role 字段。
  useEffect(() => {
    if (!user?.token) return undefined;
    const current = user;
    let alive = true;
    api.me(current.token)
      .then((profile) => {
        if (!alive || !profile || !profile.role) return;
        const resolvedUserId = profile.user_id || current.user_id || getLearnerUserId(current);
        const next = {
          ...current,
          ...(resolvedUserId ? { user_id: resolvedUserId } : {}),
          nickname: profile.nickname || current.nickname,
          role: profile.role,
        };
        if (
          next.user_id !== current.user_id
          || next.role !== current.role
          || next.nickname !== current.nickname
        ) {
          setUser(next);
          setU(next);
        }
      })
      .catch(() => {
        // 服务端不可达时保留本机登录态；真正的鉴权错误由各业务接口统一处理。
      });
    return () => { alive = false; };
  }, [user?.token]);

  // 账号变了（登录、退出、异步恢复）就按新账号重新校验视图权限：
  // 学生账号永远拿不到教师视图，教师账号保留上次选的学生/老师视图。
  useEffect(() => {
    setViewRoleState((prev) => resolveViewRole(user, prev));
  }, [user?.user_id, user?.role]);

  useEffect(() => {
    let timer = 0;
    const schedule = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => backupClientState(getUser()), 160);
    };
    window.addEventListener("gs-client-state-change", schedule);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("gs-client-state-change", schedule);
    };
  }, [backupClientState]);

  // 记住上一个站内页面：退出教师入口、登录完都靠它回到原来的地方。
  useEffect(() => {
    trackPath(loc.pathname);
  }, [loc.pathname]);



  const toggleSound = useCallback(() => {
    setSoundOnState(setSoundOn(!isOn()));
  }, []);

  useEffect(() => {
    const cleanup = bindGlobal();
    const syncSound = () => setSoundOnState(isOn());
    const onStorage = (event) => {
      if (event.key === "gs_sound") syncSound();
    };
    window.addEventListener("gs-sound-change", syncSound);
    window.addEventListener("storage", onStorage);
    return () => {
      cleanup();
      window.removeEventListener("gs-sound-change", syncSound);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);

  // 运营页不弹免责声明：灰层会盖住口令框，管理员点不到「进入」。
  useEffect(() => {
    if (loc.pathname.startsWith("/admin") && welcome) setWelcome(false);
  }, [loc.pathname, welcome]);

  useEffect(() => {
    // 管理员状态（页脚「运营」入口是否出现）跟着口令变，换页也同步一次
    const sync = () => {
      const on = !!getAdminToken();
      setAdminOn(on);
      if (!on) {
        setAdminInput("");
        setAdminErr("");
      }
    };
    sync();
    return subscribeAdmin(sync);
  }, []);

  useEffect(() => {
    if (!adminOpen) {
      setAdminInput("");
      setAdminErr("");
    }
  }, [adminOpen]);

  const toast = useCallback((msg) => {
    setToastMsg(msg);
    window.clearTimeout(window.__gsToast);
    window.__gsToast = window.setTimeout(() => setToastMsg(""), 2600);
  }, []);

  const switchViewRole = useCallback((next) => {
    if (next === ROLE.TEACHER) {
      // 普通学生点「老师」只给提示，不改视图、不改路由。
      if (!canEnterTeacherView(user)) {
        toast("当前账号不是教师");
        return false;
      }
      setViewRoleState(ROLE.TEACHER);
      setStoredViewRole(ROLE.TEACHER);
      return true;
    }
    const resolved = user ? ROLE.STUDENT : ROLE.GUEST;
    setViewRoleState(resolved);
    setStoredViewRole(resolved);
    return true;
  }, [toast, user]);

  useQbankAutoRefresh({
    enabled: authReady && (loc.pathname === "/bank" || loc.pathname === "/settings"),
    user,
    toast,
  });

  useEffect(() => {
    let cancelled = false;
    let timer = null;

    const poll = async () => {
      try {
        const status = await api.seedStatus();
        if (cancelled) return;
        setSeedStatus(status);
        if (status.state === "running") {
          seedDoneToastShown.current = false;
          timer = window.setTimeout(poll, 1500);
        } else if (status.state === "done") {
          if (Number(status.total || 0) > 0 && !seedDoneToastShown.current) {
            seedDoneToastShown.current = true;
            toast(`题库导入完成，共 ${Number(status.ok || 0).toLocaleString("zh-CN")} 道`);
          }
        }
      } catch (e) {
        // 服务刚启动时允许短暂连不上；恢复后继续同步导入进度。
        if (!cancelled) timer = window.setTimeout(poll, 1500);
      }
    };

    poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [seedPollKey, toast]);

  const retrySeed = async () => {
    const token = getAdminToken();
    if (!token) {
      setAdminInput("");
      setAdminErr("重试导入需要管理员口令");
      setAdminOpen(true);
      return;
    }
    setSeedRetryBusy(true);
    setAdminErr("");
    try {
      const status = await api.retrySeed(token);
      seedDoneToastShown.current = false;
      setSeedStatus(status);
      setSeedPollKey((n) => n + 1);
      toast("已重新开始导入题库");
    } catch (e) {
      if (e.status === 403) {
        setAdminErr(e.message || "管理员口令不正确");
        setAdminOpen(true);
      } else {
        toast(e.message || "重试失败");
      }
    } finally {
      setSeedRetryBusy(false);
    }
  };

  const doLogin = useCallback((u) => {
    loggingOut.current = false;
    api.setLoggingOut(false);
    setUser(u);
    setU(u);
    setAuthReady(true);
    setAuthExpired(false);
    const nextView = defaultViewRole(u);
    setViewRoleState(nextView);
    setStoredViewRole(nextView);
    backupClientState(u);
  }, [backupClientState]);

  const doLogout = useCallback(async () => {
    loggingOut.current = true;
    api.setLoggingOut(true);
    try {
      if (user && user.token) await api.logout();
    } catch (e) {
      // 服务端不可达时仍清掉本机登录态，避免界面继续显示已登录。
    } finally {
      clearUser();
      setU(null);
      setViewRoleState(ROLE.GUEST);
      setStoredViewRole(ROLE.GUEST);
      setAuthReady(true);
      setAuthExpired(false);
      backupClientState(null);
      nav("/");
      window.setTimeout(() => {
        loggingOut.current = false;
        api.setLoggingOut(false);
      }, 2000);
    }
  }, [backupClientState, nav, user]);

  // 只要打开系统就把云端叫醒（10 分钟内不重复）：不登录、不进班也拉，
  // 免得老师必须先点「进入班级看板」才等到冷启动结束。
  useEffect(() => {
    const WARM_KEY = "gs_cloud_warm_at";
    const last = Number(window.localStorage.getItem(WARM_KEY) || 0);
    if (Date.now() - last < 10 * 60 * 1000) return;
    window.localStorage.setItem(WARM_KEY, String(Date.now()));
    api.cloudWarmup().catch(() => {});
  }, []);

  useEffect(() => {
    const onStorage = (e) => {
      if (e.key !== "gs_user") return;
      let next = null;
      if (e.newValue) {
        try { next = JSON.parse(e.newValue); } catch (err) { next = null; }
      }
      setUser(next);
      setU(next);
      if (user && !next) {
        setAuthExpired(true);
        toast("登录已在其他标签页失效，请重新登录");
      } else {
        setAuthExpired(false);
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [toast, user]);

  useEffect(() => {
    const onAuthExpired = () => {
      // 显式退出时会主动撤销 token；忽略同时到达的 401，避免退出后误显示“登录失效”。
      if (loggingOut.current) return;
      setU(null);
      setAuthExpired(true);
      toast("登录已失效，请重新登录");
      const path = loc.pathname;
      if (path === "/settings" || path.startsWith("/teacher")) {
        nav("/login", { replace: true, state: { authExpired: true } });
      }
    };
    window.addEventListener("gs-auth-expired", onAuthExpired);
    return () => window.removeEventListener("gs-auth-expired", onAuthExpired);
  }, [loc.pathname, nav, toast]);

  const ctx = {
    user, authExpired, doLogin, doLogout, toast, seedStatus,
    soundOn, toggleSound, viewRole, switchViewRole,
  };

  return (
    <Ctx.Provider value={ctx}>
      <OverlapAudit />
      <div className="shell">
        <CustomBackgroundLayer />
        <Header
          user={user}
          viewRole={viewRole}
          authReady={authReady}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onSwitchViewRole={switchViewRole}
        />
        <SeedBanner status={seedStatus} onRetry={retrySeed} retrying={seedRetryBusy} />
        <main className="page">
          <Routes>
            <Route path="/" element={<RootRedirect />} />
            <Route path="/home" element={<Workbench />} />
            <Route path="/bank" element={<Bank />} />
            <Route path="/practice/:id" element={<Practice />} />
            <Route path="/exam/:year/:paper" element={<ExamYearPage />} />
            <Route path="/exam/:year" element={<ExamYearPage />} />
            <Route path="/diagnostic" element={<Diagnostic />} />
            <Route path="/me" element={<Profile />} />
            <Route path="/leaderboard" element={<Leaderboard />} />
            <Route path="/books/:kind" element={<StudyBooks />} />
            <Route path="/settings" element={<Settings />} />
            <Route path="/login" element={<Login />} />
            <Route path="/about" element={<About />} />
            <Route path="/guide" element={<Guide />} />
            <Route path="/teacher" element={<Teacher />} />
            <Route path="/teacher/class" element={<Teacher section="class" />} />
            <Route path="/teacher/review" element={<Teacher section="review" />} />
            <Route path="/teacher/reports" element={<Teacher section="reports" />} />
            <Route path="/teacher/publish" element={<Teacher section="publish" />} />
            <Route path="/teacher/roster" element={<Teacher section="roster" />} />
            <Route path="/admin" element={<AdminGate><AdminUsers /></AdminGate>} />
            <Route path="/admin/import" element={<AdminGate><AdminImport /></AdminGate>} />
            <Route path="/admin/publish" element={<AdminGate adminOnly><AdminPublish /></AdminGate>} />
            <Route path="/admin/review" element={<AdminGate><AdminReview /></AdminGate>} />
            <Route path="/admin/token" element={<AdminGate adminOnly><AdminToken /></AdminGate>} />
            <Route path="/admin/teacher-new" element={<AdminGate adminOnly><AdminTeacherNew /></AdminGate>} />
            <Route path="/admin/question-new" element={<AdminGate><AdminQuestionNew /></AdminGate>} />
            <Route path="*" element={<div className="container"><div className="empty">这一页不存在。<NavLink to="/bank" style={{ color: "var(--accent)" }}>回题库</NavLink></div></div>} />
          </Routes>
        </main>
        <footer className="footer">
          <div className="footer-inner">
            <span>题目仅用于个人学习与教学 · 版权归原作者与出版方</span>
            <div className="footer-team">
              <div className="footer-team-line">
                <span>开发者：牟一诚</span>
                <span aria-hidden="true">　·　</span>
                <span>指导教师：韩邦合</span>
                <span aria-hidden="true">　·　</span>
                <button
                  type="button"
                  className="footer-team-toggle"
                  aria-expanded={footerTeamOpen}
                  aria-controls="footer-team-list"
                  aria-label="团队成员，5 人"
                  onClick={() => setFooterTeamOpen((open) => !open)}
                >
                  团队
                  <span className="footer-team-caret" aria-hidden="true" />
                </button>
              </div>
              {footerTeamOpen && (
                <ul id="footer-team-list" className="footer-team-list" aria-label="团队成员">
                  <li>牟一诚</li>
                  <li>梁杏安</li>
                  <li>王奎发</li>
                  <li>段泽彬</li>
                  <li>马轩容</li>
                </ul>
              )}
            </div>
            <nav className="footer-links" aria-label="页脚链接">
              <NavLink to="/guide">使用说明</NavLink>
              <NavLink to="/about">免责声明</NavLink>
              <NavLink
                to="/teacher"
                onClick={() => {
                  // 教师账号从页脚进教师页时，顶栏也同步切到教师视图。
                  if (canEnterTeacherView(user)) switchViewRole(ROLE.TEACHER);
                }}
              >
                教师
              </NavLink>
              <button
                type="button"
                className="footer-admin-link"
                onClick={() => {
                  // 已经在管理员模式：直接进运营页，不再二次要口令；退出走运营页里的「退出管理员」
                  if (adminOn) { nav("/admin"); return; }
                  setAdminInput("");
                  setAdminErr("");
                  setAdminOpen(true);
                }}
              >
                运营
              </button>
            </nav>
            <span className="footer-version">V2.0 · 2026-12-07</span>
          </div>
        </footer>
        <MobileDock user={user} viewRole={viewRole} />
      </div>

      {toastMsg && <div className="toast">{toastMsg}</div>}

      {welcome && (
        <Modal title="免责声明" onClose={() => setWelcome(false)}>
          <p className="sm" style={{ marginTop: 0, lineHeight: 1.9 }}>
            本程序为个人开发的本地学习工具，用于高等数学题目的检索、练习与错题整理，不用于经营活动，
            不提供学历教育或培训服务。
          </p>
          <p className="sm" style={{ lineHeight: 1.9 }}>
            题库内容取自 1987—2025 年全国硕士研究生招生考试数学（一）试题、
            第 9—16 届全国大学生数学竞赛初赛及决赛试题、同济大学《高等数学》（第八版）教材习题，
            著作权属于原著作权人。本程序未取得授权，仅将其用于个人学习，不销售、不对外提供下载。
            著作权人认为内容侵犯其权益的，可联系维护者，核实后于 24 小时内移除。
          </p>
          <p className="sm" style={{ lineHeight: 1.9 }}>
            题目与解析由人工整理并使用自动化工具辅助标注，可能存在错误，答案以教材及考试官方公布的答案为准。
            AI 讲解由使用者自行提供的第三方模型密钥调用，生成内容由该模型产生，费用自理，密钥不收集、不上传。
          </p>
          <p className="dim xs">全部条款见页脚「免责声明」，可随时查阅。</p>
          <div style={{ display: "flex", justifyContent: "flex-end", marginTop: 20 }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                disclaimerAcknowledgedThisSession = true;
                try {
                  localStorage.setItem(DISCLAIMER_KEY, new Date().toISOString());
                } catch (e) {
                  // 本地存储不可用时仍允许关闭；本次会话内不再重复弹出。
                }
                setWelcome(false);
              }}
            >
              我已阅读并同意
            </button>
          </div>
        </Modal>
      )}

      {adminOpen && (
        <Modal title="管理员口令" onClose={() => setAdminOpen(false)}>
          <input
            className="input" type="password" placeholder="输入口令"
            autoComplete="new-password"
            value={adminInput} onChange={(e) => { setAdminInput(e.target.value); if (adminErr) setAdminErr(""); }}
            onKeyDown={(e) => { if (e.key === "Enter") unlockAdmin(adminInput); }}
          />
          {adminErr && (
            <div className="notice" style={{ marginTop: 12, borderLeftColor: "var(--bad)" }}>{adminErr}</div>
          )}
          <div style={{ display: "flex", gap: 8, marginTop: 16 }}>
            <button
              type="button" className="btn btn-primary" disabled={adminBusy}
              onClick={() => unlockAdmin(adminInput)}
            >
              {adminBusy ? "校验中…" : "进入运营页"}
            </button>
            <button type="button" className="btn" onClick={() => setAdminOpen(false)}>取消</button>
          </div>
          <p className="dim xs" style={{ marginBottom: 0 }}>
            管理员口令只在本会话有效。解锁后可在运营页退出管理员模式。
          </p>
        </Modal>
      )}

    </Ctx.Provider>
  );
}
