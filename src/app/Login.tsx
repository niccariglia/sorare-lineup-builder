"use client";

import { useState } from "react";
import { USER_COOKIE } from "@/lib/user";

const MONTH = 30 * 24 * 3600;

/** Sets (or clears, with null) the Sorare username this browser opens Gimme5 with. */
export function saveUser(slug: string | null, remember = false) {
  if (!slug) document.cookie = `${USER_COOKIE}=; path=/; max-age=0; samesite=lax`;
  else document.cookie = `${USER_COOKIE}=${encodeURIComponent(slug)}; path=/; samesite=lax${remember ? `; max-age=${MONTH}` : ""}`;
}

/** Sign-in screen: the Sorare username (public gallery, no password) and "remember me for 30 days". */
export function Login({ error, value = "" }: { error?: string | null; value?: string }) {
  const [name, setName] = useState(value);
  const [remember, setRemember] = useState(true);
  const [busy, setBusy] = useState(false);
  function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setBusy(true);
    saveUser(n, remember);
    window.location.href = "/";
  }
  return (
    <main className="login">
      <div className="logincard">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/mark.svg" alt="" className="loginmark" />
        <h1>
          gimme<span>5</span>
        </h1>
        <p className="loginsub">Le formazioni migliori dalla tua galleria Sorare</p>
        <form onSubmit={submit}>
          <label htmlFor="u">Nome utente Sorare</label>
          <input
            id="u"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="es. nic.cariglia"
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="username"
            spellCheck={false}
            autoFocus
            required
          />
          <label className="remember">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Ricordami per 30 giorni
          </label>
          {error && <p className="loginerr">{error}</p>}
          <button type="submit" disabled={busy}>
            {busy ? "Carico la tua galleria…" : "Entra"}
          </button>
          {busy && <p className="loginhint">La prima volta può volerci un paio di minuti.</p>}
        </form>
      </div>
    </main>
  );
}
