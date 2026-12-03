import React, { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import * as api from "../lib/api";
import { useApp } from "../App";
import { prevPath } from "../lib/store";

export default function Login() {
  const { doLogin, toast, authExpired } = useApp();
  const nav = useNavigate();
  const loc = useLocation();
  const [mode, setMode] = useState("login");
  const [nickname, setNickname] = useState("");
  const [password, setPassword] = useState("");
  const [classCode, setClassCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  const submit = async (e) => {
    e.preventDefault();
    setErr(""); setBusy(true);
    try {
      const r = mode === "login"
        ? await api.login(nickname.trim(), password)
        : await api.register(nickname.trim(), password, classCode.trim());
      doLogin({ user_id: r.user_id, nickname: r.nickname, role: r.role, token: r.token });
      toast(mode === "login" ? "登录好了" : "注册好了，直接能用");
      // 登录/注册完成后一律进首页。题库只是其中一项功能，不该当落地页；
      // 靠「上一个访问过的页面」猜落点会把从题库点登录的人又送回题库。
      nav("/home", { replace: true });
    } catch (e2) {
      setErr(e2.message);
    } finally { setBusy(false); }
  };

  return (
    <div className="container-form login-page">
      <header className="login-hero">
        <span className="login-hero-mark" aria-hidden="true">∫</span>
        <div>
          <div className="label">{mode === "login" ? "登录" : "注册"}</div>
          <h1 className="h1">
            {mode === "login" ? "回到你的档案" : "开一个账号"}
          </h1>
          <p className="sm muted">
            只要昵称和密码。不要学号、手机号、邮箱，也不做实名。
          </p>
        </div>
      </header>
      {(authExpired || (loc.state && loc.state.authExpired)) && (
        <div className="notice" style={{ marginTop: 16, borderLeftColor: "var(--bad)" }}>
          登录已失效，请重新登录。
        </div>
      )}

      <div className="login-card">
      <div className="login-mode-tabs">
        {[["login", "登录"], ["register", "注册"]].map(([k, label]) => (
          <button
            key={k} type="button" onClick={() => { setMode(k); setErr(""); }}
            className={mode === k ? "is-active" : ""}
            aria-pressed={mode === k}
          >
            {label}
          </button>
        ))}
      </div>

      <form className="login-form" onSubmit={submit}>
        <div className="field">
          <label htmlFor="n">昵称</label>
          <input id="n" className="input" value={nickname} onChange={(e) => setNickname(e.target.value)}
            placeholder="两个字以上" autoComplete="username" />
        </div>
        <div className="field">
          <label htmlFor="p">密码</label>
          <input id="p" className="input" type="password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="四位以上" autoComplete="current-password" />
        </div>
        {mode === "register" && (
          <div className="field">
            <label htmlFor="c">班级码（选填）</label>
            <input id="c" className="input" value={classCode} onChange={(e) => setClassCode(e.target.value)}
              placeholder="有就填，没有也能用" />
            <div className="dim xs">老师给的码填这里就归到那个班；不填就是个人使用，功能一样。</div>
          </div>
        )}

        {err && <div className="notice" style={{ borderLeftColor: "var(--bad)", marginBottom: 12 }}>{err}</div>}

        <button className="btn btn-primary btn-lg btn-block" type="submit" disabled={busy}>
          {busy ? "稍等…" : mode === "login" ? "登录" : "注册并开始"}
        </button>
      </form>
      </div>

      <p className="dim xs login-legal">
        继续即表示同意 <Link to="/about" style={{ color: "var(--accent)" }}>免责声明</Link>。
      </p>
    </div>
  );
}
