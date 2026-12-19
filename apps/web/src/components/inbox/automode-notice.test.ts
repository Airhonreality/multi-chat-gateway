import { describe, expect, it } from "vitest";
import { automodeChangeNotice, oppositeAutomode } from "./automode-notice";

describe("oppositeAutomode", () => {
  it("alterna entre IA y humano", () => {
    expect(oppositeAutomode("AI_ON")).toBe("HUMAN");
    expect(oppositeAutomode("HUMAN")).toBe("AI_ON");
  });
});

describe("automodeChangeNotice", () => {
  it("no avisa en la primera lectura", () => {
    expect(automodeChangeNotice(null, { conversationId: "c1", automode: "AI_ON" })).toBeNull();
  });

  it("no avisa si el modo no cambió", () => {
    expect(
      automodeChangeNotice(
        { conversationId: "c1", automode: "HUMAN" },
        { conversationId: "c1", automode: "HUMAN" },
      ),
    ).toBeNull();
  });

  it("no avisa al cambiar de conversación", () => {
    expect(
      automodeChangeNotice(
        { conversationId: "c1", automode: "AI_ON" },
        { conversationId: "c2", automode: "HUMAN" },
      ),
    ).toBeNull();
  });

  it("avisa con el modo anterior para deshacer", () => {
    expect(
      automodeChangeNotice(
        { conversationId: "c1", automode: "AI_ON" },
        { conversationId: "c1", automode: "HUMAN" },
      ),
    ).toEqual({ conversationId: "c1", previous: "AI_ON", current: "HUMAN", cause: "toggle" });
  });

  it("marca el cambio como envío manual cuando lo causa un mensaje (D-15)", () => {
    expect(
      automodeChangeNotice(
        { conversationId: "c1", automode: "AI_ON" },
        { conversationId: "c1", automode: "HUMAN" },
        "send",
      ),
    ).toEqual({ conversationId: "c1", previous: "AI_ON", current: "HUMAN", cause: "send" });
  });
});
