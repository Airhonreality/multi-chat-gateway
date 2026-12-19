import { afterEach, describe, expect, it } from "vitest";
import { dayHeading, dayKeyOf, horaLocal, timelineWithDaySeparators } from "./day-groups";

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

describe("timelineWithDaySeparators con mensajes desordenados", () => {
  it("ordena por fecha y nunca repite la clave de un separador", () => {
    const items = [
      { id: "a", occurredAt: "2026-12-06T10:00:00Z" },
      { id: "b", occurredAt: "2026-12-05T10:00:00Z" },
      { id: "c", occurredAt: "2026-12-06T11:00:00Z" },
    ];
    const timeline = timelineWithDaySeparators(items, "Europe/Madrid");
    const keys = timeline.map((t) => t.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(timeline.filter((t) => t.kind === "message").map((t) => t.key)).toEqual(["b", "a", "c"]);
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

describe("zona horaria del navegador (no fija Madrid)", () => {
  // Node relee process.env.TZ en caliente: simula un usuario en Colombia (UTC-5).
  const zonaOriginal = process.env.TZ;
  const fijarZona = (zona: string | undefined) => {
    if (zona === undefined) delete process.env.TZ;
    else process.env.TZ = zona;
  };
  afterEach(() => fijarZona(zonaOriginal));

  it("horaLocal muestra la hora en la zona del usuario", () => {
    fijarZona("America/Bogota");
    // 01:35Z del 15 es 20:35 del 14 en Colombia; en Madrid sería 02:35.
    expect(horaLocal("2026-12-15T01:35:41Z")).toBe("20:35");
  });

  it("horaLocal acepta una zona explícita", () => {
    expect(horaLocal("2026-12-15T01:35:41Z", "Europe/Madrid")).toBe("02:35");
  });

  it("horaLocal de una fecha inválida devuelve cadena vacía", () => {
    expect(horaLocal("no-es-fecha")).toBe("");
  });

  it("'Hoy' se decide en la zona del usuario, igual que la hora que se muestra", () => {
    fijarZona("America/Bogota");
    // Ambos son el 14 en Colombia (21:00 y 17:00). En Madrid serían días distintos.
    const now = new Date("2026-12-15T02:00:00Z");
    expect(dayHeading(new Date("2026-12-14T22:00:00Z"), now, "Hoy")).toBe("Hoy");
  });
});
