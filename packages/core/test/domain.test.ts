import { describe, expect, it } from "vitest";
import {
  aiDraftCanTransition,
  isCustomerWindowOpen,
  canTransitionAutomode,
  messageCanTransition,
  outboxCanTransition,
} from "../src/domain";

describe("core: automode transitions", () => {
  it("permite AI_ON -> HUMAN", () => {
    expect(canTransitionAutomode("AI_ON", "HUMAN")).toBe(true);
  });

  it("permite HUMAN -> AI_ON (operador explícito)", () => {
    expect(canTransitionAutomode("HUMAN", "AI_ON")).toBe(true);
  });

  it("rechaza mismo estado", () => {
    expect(canTransitionAutomode("AI_ON", "AI_ON")).toBe(false);
    expect(canTransitionAutomode("HUMAN", "HUMAN")).toBe(false);
  });
});

describe("core: message status transitions", () => {
  it("queued -> sending -> sent", () => {
    expect(messageCanTransition("queued", "sending")).toBe(true);
    expect(messageCanTransition("sending", "sent")).toBe(true);
  });

  it("no permite sent -> queued", () => {
    expect(messageCanTransition("sent", "queued")).toBe(false);
  });

  it("no permite desde terminales", () => {
    expect(messageCanTransition("failed", "sent")).toBe(false);
    expect(messageCanTransition("read", "delivered")).toBe(false);
  });
});

describe("core: outbox transitions", () => {
  it("pending -> claimed -> done", () => {
    expect(outboxCanTransition("pending", "claimed")).toBe(true);
    expect(outboxCanTransition("claimed", "done")).toBe(true);
  });

  it("claimed -> retry -> claimed", () => {
    expect(outboxCanTransition("claimed", "retry")).toBe(true);
    expect(outboxCanTransition("retry", "claimed")).toBe(true);
  });

  it("no permite dead -> pending", () => {
    expect(outboxCanTransition("dead", "pending")).toBe(false);
  });
});

describe("core: ventana de 24 h, borradores de IA", () => {
  const now = new Date("2024-06-02T10:00:00Z");

  it("la ventana está abierta hasta 24 h desde el último inbound y cerrada después", () => {
    expect(isCustomerWindowOpen(new Date("2024-06-01T10:00:00Z"), now)).toBe(true);
    expect(isCustomerWindowOpen(new Date("2024-06-01T09:59:00Z"), now)).toBe(false);
  });

  it("sin inbound registrado la ventana está cerrada", () => {
    expect(isCustomerWindowOpen(null, now)).toBe(false);
  });

  it("el canal baileys-gateway no tiene ventana: siempre abierta, con o sin inbound", () => {
    expect(isCustomerWindowOpen(null, now, "baileys-gateway")).toBe(true);
    expect(isCustomerWindowOpen(new Date("2024-05-01T10:00:00Z"), now, "baileys-gateway")).toBe(true);
  });

  it("otros proveedores mantienen la regla de 24 h", () => {
    expect(isCustomerWindowOpen(null, now, "cloud-api")).toBe(false);
    expect(isCustomerWindowOpen(new Date("2024-05-01T10:00:00Z"), now, "cloud-api")).toBe(false);
    expect(isCustomerWindowOpen(new Date("2024-06-01T10:00:00Z"), now, "cloud-api")).toBe(true);
  });

  it("un borrador pendiente se aprueba, rechaza o reemplaza; los decididos no vuelven a pendiente", () => {
    expect(aiDraftCanTransition("pending", "approved")).toBe(true);
    expect(aiDraftCanTransition("pending", "rejected")).toBe(true);
    expect(aiDraftCanTransition("approved", "pending")).toBe(false);
    expect(aiDraftCanTransition("rejected", "approved")).toBe(false);
    expect(aiDraftCanTransition("approved", "sent")).toBe(true);
  });
});
