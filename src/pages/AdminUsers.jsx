import React, { useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../lib/api";
import { getAdminToken, setAdminToken } from "../lib/store";

export default function AdminUsers() {
  const currentToken = getAdminToken();
  const [form, setForm] = useState({
    nickname: "",
    adminToken: currentToken,
  });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [result, setResult] = useState(null);

  const submit = async (event) => {
    event.preventDefault();
    const nickname = form.nickname.trim();
    const token = form.adminToken.trim();
    setMessage("");
    setResult(null);
    if (!nickname) {
      setMessage("请输入要设为教师的账号昵称");
      return;
    }
    if (!token) {
      setMessage("请输入管理员口令");
      return;
    }
    setBusy(true);
    try {
      const response = await api.promoteTeacher(nickname, token);
      setAdminToken(token);
      setResult(response);
      setMessage(
        `已处理 ${response.after.nickname}：${response.before.role} → ${response.after.role}`,
      );
      setForm((previous) => ({ ...previous, nickname: "" }));
    } catch (error) {
      setMessage(error?.message || "升级失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-tool-page admin-users-page">
      <Link className="admin-tool-back" to="/home">← 返回首页</Link>

      <section className="admin-tool-card">
        <div className="label">管理员</div>
        <h1>账号管理</h1>
        <p>
          把已经注册的学生账号改为教师，不需要重新注册，账号原有学习记录会保留。
          修改后退出并重新登录，即可进入教师工作台。
        </p>
        <form className="admin-tool-form" onSubmit={submit} data-testid="promote-teacher-form">
          <label className="field">
            <span>已有账号昵称</span>
            <input
              className="input"
              name="nickname"
              placeholder="例如 laoshi2026"
              value={form.nickname}
              onChange={(event) => setForm({ ...form, nickname: event.target.value })}
            />
          </label>
          <label className="field">
            <span>管理员口令</span>
            <input
              className="input"
              name="adminToken"
              type="password"
              autoComplete="current-password"
              placeholder="管理员口令"
              value={form.adminToken}
              onChange={(event) => setForm({ ...form, adminToken: event.target.value })}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "升级中…" : "设为教师"}
          </button>
        </form>
        {message && (
          <div
            className={`admin-tool-message ${result ? "is-ok" : "is-error"}`}
            role={result ? "status" : "alert"}
          >
            {message}
            {result && (
              <span className="admin-user-record">
                {" "}用户记录：{result.after.user_id} / {result.after.nickname} / {result.after.role}
              </span>
            )}
          </div>
        )}
      </section>

      <nav className="admin-hub-links" aria-label="其他管理员工具">
        <Link to="/admin/import">导入题库</Link>
        <Link to="/admin/review">审核队列</Link>
        <Link to="/admin/teacher-new">新建教师账号</Link>
        <Link to="/admin/token">修改管理员口令</Link>
      </nav>
    </div>
  );
}
