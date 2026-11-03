import { describe, expect, it } from "vitest";
import {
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
