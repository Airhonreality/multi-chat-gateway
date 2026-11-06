import { describe, expect, it } from "vitest";
import { nextStatus } from "../src/status";

describe("avance monótono de estados de mensaje", () => {
  it("avanza de sent a delivered y de delivered a read", () => {
    expect(nextStatus("sent", "delivered")).toBe("delivered");
    expect(nextStatus("delivered", "read")).toBe("read");
    expect(nextStatus("sent", "read")).toBe("read");
  });

  it("nunca retrocede: read no pasa a delivered ni a sent", () => {
    expect(nextStatus("read", "delivered")).toBeNull();
    expect(nextStatus("read", "sent")).toBeNull();
    expect(nextStatus("delivered", "sent")).toBeNull();
  });

  it("no reaplica el mismo estado", () => {
    expect(nextStatus("delivered", "delivered")).toBeNull();
  });

  it("failed solo aplica antes de delivered", () => {
    expect(nextStatus("sent", "failed")).toBe("failed");
    expect(nextStatus("sending", "failed")).toBe("failed");
    expect(nextStatus("delivered", "failed")).toBeNull();
    expect(nextStatus("read", "failed")).toBeNull();
  });

  it("failed es terminal", () => {
    expect(nextStatus("failed", "delivered")).toBeNull();
    expect(nextStatus("failed", "read")).toBeNull();
    expect(nextStatus("failed", "sent")).toBeNull();
  });

  it("un estado desconocido o sin provider id se puede actualizar", () => {
    expect(nextStatus("unknown", "sent")).toBe("sent");
    expect(nextStatus("unknown", "delivered")).toBe("delivered");
  });
});
