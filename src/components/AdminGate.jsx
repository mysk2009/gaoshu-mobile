import React, { useEffect, useState } from "react";
import * as api from "../lib/api";
import { getAdminToken, setAdminToken, subscribeAdmin } from "../lib/store";
import { useApp } from "../App";

/**
 * 运营页的门：
 * - 老师默认能进有限运营功能，但管理员专属页仍然需要口令；
 * - 学生/未登录用户进运营页仍然需要口令；
 * - 管理员身份只由口令决定，与登录角色无关。
 */
export default function AdminGate({ children, adminOnly = false }) {
  const { toast, user } = useApp();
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
      setChecking(false);
      toast("管理员模式已开");
    } catch (e) {
      setErr(e && e.message ? e.message : "口令不对");
    } finally {
      setBusy(false);
    }
  };

  const teacherLimited = user?.role === "teacher" && !adminOnly;
  if (teacherLimited && !token) return children;
  if (token && checking) {
    return <div className="loading" role="status">正在校验管理员口令…</div>;
  }
  if (token && checked) return children;

  return (
    <div className="container-narrow" style={{ paddingTop: "12vh" }}>
      <div className="label">运营</div>
      <h1 className="h1" style={{ marginTop: 6 }}>需要管理员口令</h1>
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
        学生不需要口令：题库、练习、档案、导出都是公开的，只有「运营」要口令。
      </p>
    </div>
  );
}
