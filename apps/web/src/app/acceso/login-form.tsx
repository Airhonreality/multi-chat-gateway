"use client";

import { useState, type FormEvent } from "react";

/** Formulario de acceso con Better Auth (correo y contraseña). El registro público está deshabilitado. */
export function LoginForm({ next }: { next: string }) {
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    setPending(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: data.get("email"), password: data.get("password") }),
      });
      if (res.ok) {
        window.location.assign(next);
        return;
      }
      setError(res.status === 503 ? "El acceso no está disponible en este momento." : "Correo o contraseña no válidos.");
    } catch {
      setError("No se pudo contactar con el servidor. Inténtalo de nuevo.");
    } finally {
      setPending(false);
    }
  }

  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 360 }}>
      <h1>Acceder</h1>
      <form onSubmit={onSubmit} aria-label="Acceso">
        <label style={{ display: "block", marginBottom: 12 }}>
          Correo electrónico
          <input name="email" type="email" required autoComplete="username" style={{ display: "block", width: "100%" }} />
        </label>
        <label style={{ display: "block", marginBottom: 12 }}>
          Contraseña
          <input name="password" type="password" required autoComplete="current-password" style={{ display: "block", width: "100%" }} />
        </label>
        <button type="submit" disabled={pending}>
          Entrar
        </button>
      </form>
      {error ? <p role="alert">{error}</p> : null}
    </main>
  );
}
