import { describe, expect, it } from "vitest";
import { dayHeading, dayKeyOf, timelineWithDaySeparators } from "./day-groups";

const msg = (id: string, occurredAt: string | null) => ({ id, occurredAt });

describe("timelineWithDaySeparators", () => {
  it("inserta un separador antes del primer mensaje de cada día", () => {
    const items = [
      msg("a", "2026-01-10T09:00:00Z"),
      msg("b", "2026-01-10T18:00:00Z"),
      msg("c", "2026-01-11T08:00:00Z"),
    ];
    const timeline = timelineWithDaySeparators(items, "UTC");
    expect(timeline.map((t) => (t.kind === "separator" ? `sep:${t.dayKey}` : t.message.id))).toEqual([
      "sep:2026-01-10",
      "a",
      "b",
      "sep:2026-01-11",
      "c",
    ]);
  });

  it("agrupa por el día de la zona indicada, no por UTC", () => {
    // 23:30 UTC del 10 es ya el 11 en Madrid (UTC+1 en enero).
    const items = [msg("a", "2026-01-10T22:30:00Z"), msg("b", "2026-01-10T23:30:00Z")];
    const timeline = timelineWithDaySeparators(items, "Europe/Madrid");
    const separators = timeline.filter((t) => t.kind === "separator");
    expect(separators.map((s) => (s.kind === "separator" ? s.dayKey : ""))).toEqual(["2026-01-10", "2026-01-11"]);
  });

  it("no inserta separador para mensajes sin fecha ni cambia el día actual", () => {
    const items = [msg("a", null), msg("b", "2026-02-01T10:00:00Z"), msg("c", "not-a-date"), msg("d", "2026-02-01T12:00:00Z")];
    const timeline = timelineWithDaySeparators(items, "UTC");
    expect(timeline.filter((t) => t.kind === "separator")).toHaveLength(1);
    expect(timeline.map((t) => t.key)).toEqual(["a", "day-2026-02-01", "b", "c", "d"]);
  });

  it("devuelve lista vacía para entrada vacía", () => {
    expect(timelineWithDaySeparators([], "UTC")).toEqual([]);
  });
});

describe("dayKeyOf", () => {
  it("produce YYYY-MM-DD", () => {
    expect(dayKeyOf(new Date("2026-03-05T12:00:00Z"), "UTC")).toBe("2026-03-05");
  });
});

describe("dayHeading", () => {
  it("usa la etiqueta de hoy cuando el día coincide", () => {
    const now = new Date("2026-05-05T12:00:00Z");
    expect(dayHeading(new Date("2026-05-05T08:00:00Z"), now, "Hoy", "UTC")).toBe("Hoy");
  });

  it("usa fecha larga en español para otros días", () => {
    const now = new Date("2026-05-05T12:00:00Z");
    const heading = dayHeading(new Date("2026-01-03T08:00:00Z"), now, "Hoy", "UTC");
    expect(heading).toContain("2026");
    expect(heading.toLowerCase()).toContain("enero");
  });
});
