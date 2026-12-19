import { describe, expect, it } from "vitest";
import { nextVisibleConversationId } from "./keyboard-nav";

describe("nextVisibleConversationId", () => {
  const visible = ["b", "d", "f"];

  it("avanza y retrocede entre las visibles, con vuelta al inicio y al final", () => {
    expect(nextVisibleConversationId(visible, "b", "next")).toBe("d");
    expect(nextVisibleConversationId(visible, "d", "previous")).toBe("b");
    expect(nextVisibleConversationId(visible, "f", "next")).toBe("b");
    expect(nextVisibleConversationId(visible, "b", "previous")).toBe("f");
  });

  it("no salta a conversaciones que el filtro oculta", () => {
    // "c" y "e" existen en la lista completa pero no están en las visibles.
    expect(nextVisibleConversationId(visible, "b", "next")).not.toBe("c");
  });

  it("si la activa está oculta por el filtro, empieza por la primera visible", () => {
    expect(nextVisibleConversationId(visible, "c", "next")).toBe("b");
    expect(nextVisibleConversationId(visible, null, "previous")).toBe("b");
  });

  it("devuelve null cuando no hay conversaciones visibles", () => {
    expect(nextVisibleConversationId([], "a", "next")).toBeNull();
  });
});
