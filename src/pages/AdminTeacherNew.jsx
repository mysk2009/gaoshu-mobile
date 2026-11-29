import React, { useState } from "react";
import { Link } from "react-router-dom";
import * as api from "../lib/api";
import { getAdminToken } from "../lib/store";

export default function AdminTeacherNew() {
  const [form, setForm] = useState({ nickname: "", password: "" });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [success, setSuccess] = useState(false);

  const submit = async (event) => {
    event.preventDefault();
    setMessage("");
    setSuccess(false);
    if (!form.nickname.trim() || !form.password.trim()) {
      setMessage("昵称和初始密码都要填");
      return;
    }
    setBusy(true);
    try {
      const result = await api.createTeacher(
        form.nickname.trim(),
        form.password.trim(),
        getAdminToken(),
      );
      setSuccess(true);
      if (result.existing && result.promoted) {
        setMessage(
          `已将 ${result.nickname} 从 ${result.previous_role} 升级为 ${result.role}，`
          + "原有账号和学习记录已保留，请继续使用原密码登录。",
        );
      } else if (result.existing) {
        setMessage(`该昵称已经是 ${result.role} 账号，未重复创建，仍可使用原密码登录。`);
      } else {
        setMessage(`已建：${result.nickname}（角色 ${result.role}）`);
      }
      setForm({ nickname: "", password: "" });
    } catch (error) {
      setMessage(error?.message || "建号失败");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="admin-tool-page">
      <Link className="admin-tool-back" to="/admin/import">← 返回导入页</Link>
      <section className="admin-tool-card">
        <h1>新建教师账号</h1>
        <p>
          教师不开放自助注册。建完把昵称和初始密码给老师，他自己去登录页登录。
          如果昵称已经属于学生账号，提交后会直接将该账号升级为教师并保留学习记录。
        </p>
        <form className="admin-tool-form" onSubmit={submit}>
          <label className="field">
            <span>昵称</span>
            <input
              className="input"
              value={form.nickname}
              onChange={(event) => setForm({ ...form, nickname: event.target.value })}
            />
          </label>
          <label className="field">
            <span>初始密码</span>
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              value={form.password}
              onChange={(event) => setForm({ ...form, password: event.target.value })}
            />
          </label>
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "创建中…" : "建号"}
          </button>
        </form>
        {message && (
          <div
            className={`admin-tool-message ${success ? "is-ok" : "is-error"}`}
            role={success ? "status" : "alert"}
          >
            {message}
          </div>
        )}
      </section>
    </div>
  );
}
