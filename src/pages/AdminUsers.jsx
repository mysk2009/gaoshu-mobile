import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../lib/api";
import {
  getCloudAdminSecret,
  setCloudAdminSecret,
} from "../lib/store";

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
  const [adminSecret, setAdminSecretInput] = useState(() => getCloudAdminSecret());
  const [teachers, setTeachers] = useState([]);
  const [unlocked, setUnlocked] = useState(false);
  const [loading, setLoading] = useState(Boolean(getCloudAdminSecret()));
  const [busyAction, setBusyAction] = useState("");
  const [feedback, setFeedback] = useState(null);
  const [createForm, setCreateForm] = useState({ nickname: "", password: "" });

  const errorMessage = (error, fallback) =>
    error?.message || fallback;

  const readTeachers = async (secret, { persist = true, successMessage = "" } = {}) => {
    const value = String(secret || "").trim();
    if (!value) {
      setFeedback({ kind: "error", text: "请输入管理员口令", scope: "secret" });
      return false;
    }
    setLoading(true);
    setFeedback(null);
    try {
      const rows = await api.listTeacherAccounts(value);
      setTeachers(rows);
      setUnlocked(true);
      if (persist) setCloudAdminSecret(value);
      if (successMessage) {
        setFeedback({ kind: "ok", text: successMessage, scope: "secret" });
      }
      return true;
    } catch (error) {
      setUnlocked(false);
      setFeedback({
        kind: "error",
        text: errorMessage(error, "读取教师列表失败"),
        scope: "secret",
      });
      return false;
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const saved = getCloudAdminSecret();
    if (saved) readTeachers(saved, { persist: false });
  }, []);

  const saveSecret = async (event) => {
    event.preventDefault();
    setBusyAction("secret");
    try {
      const ok = await readTeachers(adminSecret, {
        successMessage: "管理员口令已保存，教师列表已更新",
      });
      if (ok) setAdminSecretInput(adminSecret.trim());
    } finally {
      setBusyAction("");
    }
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
      const teacher = await api.createCloudTeacher(
        nickname,
        password,
        adminSecret.trim(),
      );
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
      if (error?.status === 401) setUnlocked(false);
      setFeedback({
        kind: "error",
        text: errorMessage(error, "创建教师失败"),
        scope: error?.status === 401 ? "secret" : "create",
      });
    } finally {
      setBusyAction("");
    }
  };

  const disableTeacher = async (teacher) => {
    setBusyAction(`disable:${teacher.id}`);
    setFeedback(null);
    try {
      const updated = await api.disableCloudTeacher(teacher.id, adminSecret.trim());
      setTeachers((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item)),
      );
      setFeedback({
        kind: "ok",
        text: `已停用「${updated.nickname}」，该教师现在无法登录云端`,
        scope: "list",
      });
    } catch (error) {
      if (error?.status === 401) setUnlocked(false);
      setFeedback({
        kind: "error",
        text: errorMessage(error, "停用教师失败"),
        scope: error?.status === 401 ? "secret" : "list",
      });
    } finally {
      setBusyAction("");
    }
  };

  return (
    <div className="admin-tool-page admin-users-page">
      <Link className="admin-tool-back" to="/home">← 返回首页</Link>

      <section className="admin-tool-card">
        <div className="label">管理员</div>
        <h1>云端教师账号</h1>
        <p>
          在这里管理所有设备共用的云端教师账号。本机已有的老教师账号不受影响，
          仍会优先使用本机账号登录。
        </p>

        <form className="admin-tool-form" onSubmit={saveSecret} data-testid="admin-secret-form">
          <label className="field">
            <span>管理员口令</span>
            <input
              className="input"
              name="adminSecret"
              type="password"
              autoComplete="current-password"
              placeholder="输入一次后会保存在本机"
              value={adminSecret}
              onChange={(event) => setAdminSecretInput(event.target.value)}
            />
          </label>
          <button
            className="btn btn-primary"
            type="submit"
            disabled={Boolean(busyAction) || loading}
          >
            {busyAction === "secret" || loading ? "校验中…" : "保存口令并刷新"}
          </button>
        </form>

        <Feedback feedback={feedback} scope="secret" />
      </section>

      {unlocked && (
        <>
          <section className="admin-tool-card" style={{ marginTop: 14 }}>
            <h1>教师列表</h1>
            <p>停用后立即生效，该教师下次登录会被告知账号已停用。</p>
            <Feedback feedback={feedback} scope="list" />
            {teachers.length ? (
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
            ) : (
              <div className="empty">云端还没有教师账号</div>
            )}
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

      <nav className="admin-hub-links" aria-label="其他管理员工具">
        <Link to="/admin/import">导入题库</Link>
        <Link to="/admin/review">审核队列</Link>
        <Link to="/admin/teacher-new">新建教师账号</Link>
        <Link to="/admin/token">修改管理员口令</Link>
      </nav>
    </div>
  );
}
