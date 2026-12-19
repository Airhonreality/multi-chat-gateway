import { describe, expect, it } from "vitest";
import { aiReasonOf, previewOf } from "./inbox-view";
import type { Message } from "@agency/core";

describe("aiReasonOf", () => {
  it("solo el escalado de la IA es motivo mostrable", () => {
    expect(aiReasonOf("escalation")).toBe("escalated");
  });

  it("el texto libre del operador no se presenta como motivo de la IA", () => {
    expect(aiReasonOf("El operador tomó el hilo")).toBeNull();
    expect(aiReasonOf(null)).toBeNull();
  });
});

describe("previewOf", () => {
  const m = (seq: number, body: string, createdAt: string, occurredAt: string | null = null) =>
    ({ seq, body, createdAt: new Date(createdAt), occurredAt: occurredAt ? new Date(occurredAt) : null }) as unknown as Message;

  it("usa el mensaje más reciente por tiempo aunque tenga seq menor (caso real de la copia)", () => {
    const msgs = [
      m(1, "Ya te digo... Cómo estás de tiempo pa hacer lo de la empresa", "2026-12-15T01:35:41.168Z"),
      m(2, "?", "2026-12-15T01:35:41.229Z"),
      m(3, "Mk verdad que tenemos que hacer el cruce con la DIAN", "2026-12-14T22:18:45Z", "2026-12-14T22:18:45Z"),
      m(4, "Cuánto antes tu dime cuando", "2026-12-14T22:18:50Z", "2026-12-14T22:18:50Z"),
    ];
    expect(previewOf(msgs)).toBe("?");
  });

  it("usa la fecha original (occurredAt) del historial frente a la de creación", () => {
    const msgs = [
      m(1, "importado antiguo", "2026-12-15T10:00:00Z", "2026-01-01T10:00:00Z"),
      m(2, "en vivo", "2026-06-01T10:00:00Z"),
    ];
    expect(previewOf(msgs)).toBe("en vivo");
  });

  it("con la misma hora gana el seq mayor, y sin mensajes devuelve vacío", () => {
    const msgs = [m(1, "a", "2026-12-14T10:00:00Z"), m(2, "b", "2026-12-14T10:00:00Z")];
    expect(previewOf(msgs)).toBe("b");
    expect(previewOf([])).toBe("");
  });
});
