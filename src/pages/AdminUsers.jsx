import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../lib/api";
import {
  clearAdminToken,
  getAdminToken,
  setAdminToken,
  subscribeAdmin,
} from "../lib/store";
import { useApp } from "../App";

function formatCreatedAt(value) {
  const text = String(value || "").trim();
  if (!text) return "—";
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function Feedback({ feedback, scope }) {
  if (!feedback || feedback.scope !== scope) return null;
  return (
    <div
      className={`admin-tool-message ${feedback.kind === "ok" ? "is-ok" : "is-error"}`}
      role={feedback.kind === "ok" ? "status" : "alert"}
    >
      {feedback.text}
    </div>
  );
}

export default function AdminUsers() {
  const { toast, user } = useApp();
  const [token, setTokenState] = useState(() => getAdminToken());
  const [adminSecret, setAdminSecretInput] = useState("");
  const [teachers, setTeachers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busyAction, setBusyAction] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [createForm, setCreateForm] = useState({ nickname: "", password: "" });

  const isTeacher = user?.role === "teacher";
  const adminToken = String(token || "").trim();
  const adminUnlocked = Boolean(adminToken);

  const errorMessage = (error, fallback) => error?.message || fallback;

  const closeAdminMode = useCallback((message = "") => {
    clearAdminToken();
    setTokenState("");
    setTeachers([]);
    setLoading(false);
    setFeedback(message ? { kind: "error", text: message, scope: "unlock" } : null);
  }, []);

  const readTeachers = useCallback(async (secret) => {
    const value = String(secret || "").trim();
    if (!value) return false;
    setLoading(true);
    try {
      const rows = await api.listTeacherAccounts(value);
      setTeachers(rows);
      setFeedback((current) => (current?.scope === "secret" ? null : current));
      return true;
    } catch (error) {
      if (error?.status === 401) {
        closeAdminMode("管理员口令不正确或已失效，请重新解锁");
      } else {
        setFeedback({
          kind: "error",
          text: errorMessage(error, "读取教师列表失败"),
          scope: "secret",
        });
      }
      return false;
    } finally {
      setLoading(false);
    }
  }, [closeAdminMode]);

  useEffect(() => subscribeAdmin(() => {
    const next = String(getAdminToken() || "").trim();
    setTokenState(next);
    if (!next) {
      setTeachers([]);
      setLoading(false);
    }
  }), []);

  useEffect(() => {
    if (!adminUnlocked) {
      setTeachers([]);
      setLoading(false);
      return;
    }
    readTeachers(adminToken);
  }, [adminToken, adminUnlocked, readTeachers]);

  const unlockAdmin = async (event) => {
    event.preventDefault();
    const value = adminSecret.trim();
    if (!value) {
      setFeedback({ kind: "error", text: "请输入管理员口令", scope: "unlock" });
      return;
    }
    setBusyAction("unlock");
    setFeedback(null);
    try {
      await api.adminQueue(value);
      setAdminToken(value);
      setTokenState(value);
      setAdminSecretInput("");
      setFeedback({ kind: "ok", text: "管理员模式已开", scope: "unlock" });
      toast("管理员模式已开");
    } catch (error) {
      setFeedback({
        kind: "error",
        text: errorMessage(error, "管理员口令不正确"),
        scope: "unlock",
      });
    } finally {
      setBusyAction("");
    }
  };

  const exitAdmin = () => {
    closeAdminMode();
    setAdminSecretInput("");
    toast("已退出管理员");
  };

  const createTeacher = async (event) => {
    event.preventDefault();
    const nickname = createForm.nickname.trim();
    const password = createForm.password;
    if (!nickname) {
      setFeedback({ kind: "error", text: "请输入教师昵称", scope: "create" });
      return;
    }
    if (password.length < 8) {
      setFeedback({ kind: "error", text: "教师密码至少 8 位", scope: "create" });
      return;
    }
    setBusyAction("create");
    setFeedback(null);
    try {
      const teacher = await api.createCloudTeacher(nickname, password, adminToken);
      setTeachers((previous) => [
        teacher,
        ...previous.filter((item) => item.id !== teacher.id),
      ]);
      setCreateForm({ nickname: "", password: "" });
      setFeedback({
        kind: "ok",
        text: `已创建云端教师「${teacher.nickname}」，现在可以用这个昵称和密码登录`,
        scope: "create",
      });
    } catch (error) {
      if (error?.status === 401) {
        closeAdminMode("管理员口令不正确或已失效，请重新解锁");
      } else {
        setFeedback({
          kind: "error",
          text: errorMessage(error, "创建教师失败"),
          scope: "create",
        });
      }
    } finally {
      setBusyAction("");
    }
  };

  const disableTeacher = async (teacher) => {
    setBusyAction(`disable:${teacher.id}`);
    setFeedback(null);
    try {
      const updated = await api.disableCloudTeacher(teacher.id, adminToken);
      setTeachers((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item)),
      );
      setFeedback({
        kind: "ok",
        text: `已停用「${updated.nickname}」，该教师现在无法登录云端`,
        scope: "list",
      });
    } catch (error) {
      if (error?.status === 401) {
        closeAdminMode("管理员口令不正确或已失效，请重新解锁");
      } else {
        setFeedback({
          kind: "error",
          text: errorMessage(error, "停用教师失败"),
          scope: "list",
        });
      }
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="admin-tool-page admin-users-page">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <Link className="admin-tool-back" to="/home">← 返回首页</Link>
        {adminUnlocked && (
          <button className="btn btn-sm btn-quiet" type="button" onClick={exitAdmin}>
            退出管理员
          </button>
        )}
      </div>

      <section className="admin-tool-card">
        <div className="label">运营</div>
        <h1>运营工具</h1>
        <p>
          {isTeacher
            ? "老师可以直接导入题目、审核题目、手工加题和发布到自己班。管理员功能需要输入管理员口令后才会出现。"
            : "导入、审核和手工加题需要管理员口令；解锁后还会显示管理员功能。"}
        </p>
        <nav className="admin-hub-links" aria-label="运营工具">
          <Link to="/admin/import">导入题库</Link>
          <Link to="/admin/review">审核队列</Link>
          <Link to="/admin/question-new">手工加题</Link>
          {isTeacher && <Link to="/teacher/publish">发布到自己班</Link>}
        </nav>
      </section>

      {!adminUnlocked && (
        <section className="admin-tool-card" style={{ marginTop: 14 }}>
          <h1>管理员功能</h1>
          <p>
            输入管理员口令后会显示发布到所有人、新建教师账号、修改管理员口令，
            以及云端教师账号管理。
          </p>
          <form
            className="admin-tool-form"
            onSubmit={unlockAdmin}
            data-testid="admin-secret-form"
          >
            <label className="field">
              <span>管理员口令</span>
              <input
                className="input"
                name="adminSecret"
                type="password"
                autoComplete="current-password"
                placeholder="输入后仅在本次会话有效"
                value={adminSecret}
                onChange={(event) => setAdminSecretInput(event.target.value)}
              />
            </label>
            <button
              className="btn btn-primary"
              type="submit"
              disabled={busyAction === "unlock"}
            >
              {busyAction === "unlock" ? "校验中…" : "解锁管理员功能"}
            </button>
          </form>
          <Feedback feedback={feedback} scope="unlock" />
        </section>
      )}

      {adminUnlocked && (
        <>
          <section className="admin-tool-card" style={{ marginTop: 14 }}>
            <h1>管理员功能</h1>
            <p>这些入口都已解锁，点进去即可使用。</p>
            <nav className="admin-hub-links" aria-label="管理员功能">
              <Link to="/admin/publish">发布到所有人</Link>
              <Link to="/admin/teacher-new">新建教师账号</Link>
              <Link to="/admin/token">修改管理员口令</Link>
            </nav>
            <Feedback feedback={feedback} scope="unlock" />
          </section>

          <section className="admin-tool-card" style={{ marginTop: 14 }}>
            <h1>云端教师账号</h1>
            <p>
              管理所有设备共用的云端教师账号。本机已有的老教师账号不受影响，
              仍会优先使用本机账号登录。
            </p>
            <Feedback feedback={feedback} scope="secret" />
            {loading ? (
              <div className="loading">正在读取云端教师账号…</div>
            ) : teachers.length ? (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", minWidth: 560, borderCollapse: "collapse" }}>
                  <thead>
                    <tr style={{ textAlign: "left", color: "var(--ink-3)", fontSize: 12 }}>
                      <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)" }}>
                        昵称
                      </th>
                      <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)" }}>
                        状态
                      </th>
                      <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)" }}>
                        创建时间
                      </th>
                      <th style={{ padding: "8px 10px", borderBottom: "1px solid var(--line)" }}>
                        操作
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {teachers.map((teacher) => (
                      <tr key={teacher.id} style={{ fontSize: 13 }}>
                        <td style={{ padding: "11px 10px", borderBottom: "1px solid var(--line)" }}>
                          <strong>{teacher.nickname}</strong>
                          <span style={{ display: "block", color: "var(--ink-3)", fontSize: 11 }}>
                            #{teacher.id}
                          </span>
                        </td>
                        <td style={{ padding: "11px 10px", borderBottom: "1px solid var(--line)" }}>
                          <span style={{
                            color: teacher.enabled ? "var(--ok)" : "var(--bad)",
                            fontWeight: 600,
                          }}>
                            {teacher.enabled ? "已启用" : "已停用"}
                          </span>
                        </td>
                        <td style={{
                          padding: "11px 10px",
                          borderBottom: "1px solid var(--line)",
                          color: "var(--ink-2)",
                        }}>
                          {formatCreatedAt(teacher.created_at)}
                        </td>
                        <td style={{ padding: "11px 10px", borderBottom: "1px solid var(--line)" }}>
                          {teacher.enabled ? (
                            <button
                              className="btn btn-sm btn-quiet"
                              type="button"
                              disabled={Boolean(busyAction)}
                              onClick={() => disableTeacher(teacher)}
                            >
                              {busyAction === `disable:${teacher.id}` ? "停用中…" : "停用"}
                            </button>
                          ) : (
                            <span style={{ color: "var(--ink-3)" }}>不可登录</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : feedback?.scope === "secret" && feedback.kind === "error" ? (
              <div className="empty">暂时无法读取云端教师账号</div>
            ) : (
              <div className="empty">云端还没有教师账号</div>
            )}
            <Feedback feedback={feedback} scope="list" />
          </section>

          <section className="admin-tool-card" style={{ marginTop: 14 }}>
            <h1>新建教师</h1>
            <p>创建后把昵称和密码交给老师，老师可在这台或其他设备登录。</p>
            <Feedback feedback={feedback} scope="create" />
            <form
              className="admin-tool-form"
              onSubmit={createTeacher}
              data-testid="create-cloud-teacher-form"
            >
              <label className="field">
                <span>昵称</span>
                <input
                  className="input"
                  name="nickname"
                  value={createForm.nickname}
                  onChange={(event) => setCreateForm({
                    ...createForm,
                    nickname: event.target.value,
                  })}
                />
              </label>
              <label className="field">
                <span>初始密码</span>
                <input
                  className="input"
                  name="password"
                  type="password"
                  autoComplete="new-password"
                  placeholder="至少 8 位"
                  value={createForm.password}
                  onChange={(event) => setCreateForm({
                    ...createForm,
                    password: event.target.value,
                  })}
                />
              </label>
              <button
                className="btn btn-primary"
                type="submit"
                disabled={Boolean(busyAction)}
              >
                {busyAction === "create" ? "创建中…" : "创建云端教师"}
              </button>
            </form>
          </section>
        </>
      )}
    </div>
  );
}
