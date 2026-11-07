import type { ReactNode } from "react";

/** Marco común de las pantallas de administración de la instancia (canales e IA). */
export function Shell({ current, children }: { current: "canales" | "ia"; children: ReactNode }) {
  return (
    <main style={{ padding: "24px", fontFamily: "system-ui, sans-serif", maxWidth: 880 }}>
      <nav aria-label="Administración" style={{ display: "flex", gap: 16, marginBottom: 16 }}>
        <a href="/canales" aria-current={current === "canales" ? "page" : undefined}>
          Canales
        </a>
        <a href="/ajustes/ia" aria-current={current === "ia" ? "page" : undefined}>
          IA
        </a>
      </nav>
      <h1>{current === "canales" ? "Canales" : "Ajustes de IA"}</h1>
      {children}
    </main>
  );
}
