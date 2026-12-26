import { describe, expect, it } from "vitest";
import {
  formatBytes,
  historyControlAvailability,
  historyPercent,
  historyStateBadge,
  indicadorVisible,
  textoIndicadorImportacion,
  HISTORY_POLL_INTERVAL_MS,
  ordenAplicada,
  shouldPollHistory,
} from "./progress";

describe("ordenAplicada (orden de control pendiente)", () => {
  it("sigue pendiente mientras el progreso no cambia de hora de actualización", () => {
    expect(ordenAplicada("2026-12-22T10:00:00.000Z", { updatedAt: "2026-12-22T10:00:00.000Z" })).toBe(false);
  });

  it("queda aplicada cuando el gateway reporta de nuevo (cambia updatedAt)", () => {
    expect(ordenAplicada("2026-12-22T10:00:00.000Z", { updatedAt: "2026-12-22T10:00:03.000Z" })).toBe(true);
  });
});

describe("historyPercent", () => {
  it("devuelve 100 cuando la importación está completa, sin mirar los contadores", () => {
    expect(historyPercent({ state: "complete", chatsTotal: 10, chatsComplete: 0 })).toBe(100);
  });

  it("calcula el porcentaje por chats completos y redondea", () => {
    expect(historyPercent({ state: "importing", chatsTotal: 4, chatsComplete: 1 })).toBe(25);
    expect(historyPercent({ state: "importing", chatsTotal: 3, chatsComplete: 1 })).toBe(33);
  });

  it("devuelve 0 sin chats", () => {
    expect(historyPercent({ state: "pending", chatsTotal: 0, chatsComplete: 0 })).toBe(0);
  });

  it("acota al rango 0-100 ante contadores inconsistentes", () => {
    expect(historyPercent({ state: "partial", chatsTotal: 2, chatsComplete: 5 })).toBe(100);
    expect(historyPercent({ state: "partial", chatsTotal: 2, chatsComplete: -1 })).toBe(0);
  });
});

describe("shouldPollHistory", () => {
  it("sondea mientras no está completa, incluida la pausa y los errores", () => {
    for (const state of ["pending", "importing", "paused", "partial", "failed"] as const) {
      expect(shouldPollHistory(state)).toBe(true);
    }
  });

  it("deja de sondear cuando está completa", () => {
    expect(shouldPollHistory("complete")).toBe(false);
  });

  it("usa un intervalo corto de 3 s", () => {
    expect(HISTORY_POLL_INTERVAL_MS).toBe(3000);
  });
});

describe("historyStateBadge", () => {
  it("asigna una etiqueta y una variante a cada estado", () => {
    expect(historyStateBadge("pending")).toEqual({ label: "Pendiente", variant: "outline" });
    expect(historyStateBadge("importing")).toEqual({ label: "Importando", variant: "default" });
    expect(historyStateBadge("paused")).toEqual({ label: "Pausado", variant: "outline" });
    expect(historyStateBadge("complete")).toEqual({ label: "Completo", variant: "secondary" });
    expect(historyStateBadge("partial")).toEqual({ label: "Parcial", variant: "outline" });
    expect(historyStateBadge("failed")).toEqual({ label: "Con errores", variant: "destructive" });
  });
});

describe("historyControlAvailability", () => {
  it("permite pausar solo al importar o en espera", () => {
    expect(historyControlAvailability({ state: "importing", queueDead: 0 }).pause).toBe(true);
    expect(historyControlAvailability({ state: "pending", queueDead: 0 }).pause).toBe(true);
    expect(historyControlAvailability({ state: "paused", queueDead: 0 }).pause).toBe(false);
  });

  it("permite reanudar solo si está pausada", () => {
    expect(historyControlAvailability({ state: "paused", queueDead: 0 }).resume).toBe(true);
    expect(historyControlAvailability({ state: "importing", queueDead: 0 }).resume).toBe(false);
  });

  it("permite reintentar solo si hay elementos fallidos", () => {
    expect(historyControlAvailability({ state: "partial", queueDead: 3 }).retryFailed).toBe(true);
    expect(historyControlAvailability({ state: "partial", queueDead: 0 }).retryFailed).toBe(false);
  });
});

describe("formatBytes", () => {
  it("formatea en unidades binarias con coma decimal", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5 MB");
  });

  it("muestra el guion para tamaños desconocidos o inválidos", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(-1)).toBe("—");
  });
});

describe("indicador de avance en la cabecera", () => {
  it("solo es visible mientras la importación está pendiente o en curso", () => {
    expect(indicadorVisible("pending")).toBe(true);
    expect(indicadorVisible("importing")).toBe(true);
    expect(indicadorVisible("complete")).toBe(false);
    expect(indicadorVisible("partial")).toBe(false);
    expect(indicadorVisible("paused")).toBe(false);
    expect(indicadorVisible("failed")).toBe(false);
  });

  it("muestra chats hechos, total y porcentaje", () => {
    expect(textoIndicadorImportacion({ state: "importing", chatsTotal: 400, chatsComplete: 100 })).toBe(
      "Importando historial: 100 de 400 chats (25 %)",
    );
  });

  it("dice que se está preparando cuando todavía no hay chats contados", () => {
    expect(textoIndicadorImportacion({ state: "pending", chatsTotal: 0, chatsComplete: 0 })).toBe(
      "Preparando la importación del historial…",
    );
  });

  it("no muestra nada en estados que no están en curso", () => {
    expect(textoIndicadorImportacion({ state: "complete", chatsTotal: 10, chatsComplete: 10 })).toBeNull();
    expect(textoIndicadorImportacion({ state: "paused", chatsTotal: 10, chatsComplete: 3 })).toBeNull();
  });

  it("no pasa de 100 % aunque los chats completos superen el total", () => {
    expect(textoIndicadorImportacion({ state: "importing", chatsTotal: 5, chatsComplete: 9 })).toBe(
      "Importando historial: 5 de 5 chats (100 %)",
    );
  });
});
