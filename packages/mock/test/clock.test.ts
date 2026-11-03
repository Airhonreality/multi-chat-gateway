import { describe, expect, it } from "vitest";
import { ControllableClock } from "../src/clock";

describe("mock: controllable clock", () => {
  it("avanza el tiempo", () => {
    const clock = new ControllableClock(new Date("2024-01-01T00:00:00Z"));
    expect(clock.getISO()).toBe("2024-01-01T00:00:00.000Z");
    clock.advance(5000);
    expect(clock.now().getTime()).toBe(Date.parse("2024-01-01T00:00:05Z"));
  });

  it("set cambia la fecha", () => {
    const clock = new ControllableClock();
    clock.set("2024-06-15T10:30:00Z");
    expect(clock.getISO()).toBe("2024-06-15T10:30:00.000Z");
  });
});
