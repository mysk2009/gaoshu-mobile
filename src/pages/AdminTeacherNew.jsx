import React, { useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../lib/api";
import {
  getCloudAdminSecret,
  setCloudAdminSecret,
} from "../lib/store";

export default function AdminTeacherNew() {
  const savedSecret = getCloudAdminSecret();
  const [form, setForm] = useState({
    nickname: "",
    password: "",
    adminSecret: savedSecret,
  });
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    const nickname = form.nickname.trim();
    const password = form.password;
    const secret = form.adminSecret.trim();
    setFeedback(null);
    if (!nickname) {
      setFeedback({ kind: "error", text: "请输入教师昵称" });
      return;
    }
    if (password.length < 8) {
      setFeedback({ kind: "error", text: "教师密码至少 8 位" });
      return;
    }
    if (!secret) {
      setFeedback({ kind: "error", text: "请输入管理员口令" });
      return;
    }

    setBusy(true);
    try {
      const teacher = await api.createCloudTeacher(nickname, password, secret);
      setCloudAdminSecret(secret);
      setFeedback({
        kind: "ok",
        text: `已创建云端教师「${teacher.nickname}」，现在可以用这个昵称和密码登录`,
      });
      setForm({ nickname: "", password: "", adminSecret: secret });
    } catch (error) {
      setFeedback({ kind: "error", text: error?.message || "创建教师失败" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-tool-page">
      <Link className="admin-tool-back" to="/admin">← 返回教师账号管理</Link>
      <section className="admin-tool-card">
        <h1>新建云端教师</h1>
        <p>
          教师不开放自助注册。创建后把昵称和初始密码给老师，
          老师可在这台或其他设备登录云端教师账号。
        </p>
        <form className="admin-tool-form" onSubmit={submit}>
          <label className="field">
            <span>昵称</span>
            <input
              className="input"
              name="nickname"
              value={form.nickname}
              onChange={(event) => setForm({ ...form, nickname: event.target.value })}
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
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </label>
          <label className="field">
            <span>管理员口令</span>
            <input
              className="input"
              name="adminSecret"
              type="password"
              autoComplete="current-password"
              placeholder="输入一次后会保存在本机"
              value={form.adminSecret}
              onChange={(event) => setForm({ ...form, adminSecret: event.target.value })}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "创建中…" : "创建云端教师"}
          </button>
        </form>
        {feedback && (
          <div
            className={`admin-tool-message ${feedback.kind === "ok" ? "is-ok" : "is-error"}`}
            role={feedback.kind === "ok" ? "status" : "alert"}
          >
            {feedback.text}
          </div>
        )}
      </section>
    </div>
  );
}
