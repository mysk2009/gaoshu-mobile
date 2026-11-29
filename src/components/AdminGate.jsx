import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { getAdminToken, setAdminToken, subscribeAdmin } from "../lib/store";
import { useApp } from "../App";

/**
 * 运营页的门：没有管理员口令就进不去。
 * 口令不是"填了就算"，要打一次只读接口验过才放行（错的当场打回）。
 */
export default function AdminGate({ children, adminOnly = false }) {
  const { toast } = useApp();
  const [token, setToken] = useState(getAdminToken());
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [checked, setChecked] = useState(!token);
  const [checking, setChecking] = useState(!!token);

  useEffect(() => subscribeAdmin(() => {
    const next = getAdminToken();
    setToken(next);
    setInput("");
    setErr("");
    if (!next) {
      setChecked(true);
      setChecking(false);
    }
  }), []);

  useEffect(() => {
    if (!token) {
      setChecked(true);
      setChecking(false);
      return;
    }
    let alive = true;
    setChecking(true);
    api.adminQueue(token)
      .then(() => { if (alive) { setChecked(true); setErr(""); } })
      .catch((e) => {
        if (alive) {
          setAdminToken("");
          setToken("");
          setChecked(false);
          setErr(e && e.message ? e.message : "口令已失效");
        }
      })
      .finally(() => { if (alive) setChecking(false); });
    return () => { alive = false; };
  }, [token]);

  const submit = async () => {
    const t = input.trim();
    if (!t) { setErr("先把口令填上"); return; }
    setBusy(true); setErr("");
    try {
      await api.adminQueue(t);
      setAdminToken(t);
      setToken(t);
      setInput("");
      setChecked(true);
      toast("管理员模式已开");
    } catch (e) {
      setErr(e && e.message ? e.message : "口令不对");
    } finally {
      setBusy(false);
    }
  };

  void adminOnly;

  // 管理员口令是运营功能的唯一门槛。登录角色只决定普通界面，
  // 学生、教师和管理员账号都不能绕过口令直接进入管理功能。
  if (token && checked) return children;

  return (
    <div className="container-narrow" style={{ paddingTop: "12vh" }}>
      <div className="label">运营</div>
      <h1 className="h1" style={{ marginTop: 6 }}>需要管理员口令</h1>
      {checking ? (
        <div className="loading">正在校验已保存的口令…</div>
      ) : (
        <>
      <div className="admin-gate-form" style={{ display: "flex", gap: 8, marginTop: 24, maxWidth: 460 }}>
        <input
          className="input" type="password" placeholder="管理员口令" value={input}
          autoComplete="new-password"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") submit(); }}
          autoFocus
        />
        <button type="button" className="btn btn-primary" onClick={submit} disabled={busy}>
          {busy ? "校验中…" : "进入"}
        </button>
      </div>
      {err && (
        <div className="notice" style={{ marginTop: 16, maxWidth: 460, borderLeftColor: "var(--bad)" }}>
          {err}
        </div>
      )}
      <p className="dim xs" style={{ marginTop: 16, maxWidth: 460 }}>
        学生和教师的日常学习功能无需管理员口令；进入「运营」功能必须先验证口令。
      </p>
        </>
      )}
    </div>
  );
}
