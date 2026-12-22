import { describe, expect, it } from "vitest";
import { aiReasonOf, ordenarBandeja, previewOf } from "./inbox-view";
import type { Conversation, Message } from "@agency/core";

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

describe("ordenarBandeja (D8, C8: contrato de ConversationRepository)", () => {
  const conv = (id: string, lastMessageAt: string | null, createdAt: string) =>
    ({
      id,
      lastMessageAt: lastMessageAt ? new Date(lastMessageAt) : null,
      createdAt: new Date(createdAt),
    }) as unknown as Conversation;
  const ids = (cs: Conversation[]) => cs.map((c) => c.id);

  it("ordena por último mensaje descendente, sea cual sea el orden de llegada", () => {
    const a = conv("a", "2026-12-10T10:00:00Z", "2026-12-01T00:00:00Z");
    const b = conv("b", "2026-12-15T08:30:00Z", "2026-12-01T00:00:00Z");
    const c = conv("c", "2026-12-12T09:00:00Z", "2026-12-01T00:00:00Z");
    expect(ids(ordenarBandeja([a, c, b]))).toEqual(["b", "c", "a"]);
    expect(ids(ordenarBandeja([b, a, c]))).toEqual(["b", "c", "a"]);
  });

  it("sin último mensaje se ordena por su creación y no al final", () => {
    const x = conv("x", "2026-12-15T08:30:00Z", "2026-12-01T00:00:00Z");
    const n = conv("n", null, "2026-12-12T00:00:00Z");
    const y = conv("y", "2026-12-10T10:00:00Z", "2026-12-01T00:00:00Z");
    expect(ids(ordenarBandeja([y, n, x]))).toEqual(["x", "n", "y"]);
  });

  it("los empates de último mensaje siguen id descendente, con cualquier orden de entrada", () => {
    const p = conv("p", "2026-12-15T08:30:00Z", "2026-12-01T00:00:00Z");
    const q = conv("q", "2026-12-15T08:30:00Z", "2026-12-01T00:00:00Z");
    expect(ids(ordenarBandeja([p, q]))).toEqual(["q", "p"]);
    expect(ids(ordenarBandeja([q, p]))).toEqual(["q", "p"]);
  });

  it("H5: los chats fijados van primero, por hora de fijado desc, aunque tengan menos actividad", () => {
    const reciente = conv("reciente", "2026-12-15T08:30:00Z", "2026-12-01T00:00:00Z");
    const fijadoViejo = { ...conv("fv", "2026-12-02T00:00:00Z", "2026-12-01T00:00:00Z"), pinnedAt: new Date("2026-12-03T00:00:00Z") } as Conversation;
    const fijadoNuevo = { ...conv("fn", "2026-12-01T12:00:00Z", "2026-12-01T00:00:00Z"), pinnedAt: new Date("2026-12-04T00:00:00Z") } as Conversation;
    expect(ids(ordenarBandeja([reciente, fijadoViejo, fijadoNuevo]))).toEqual(["fn", "fv", "reciente"]);
  });
});
