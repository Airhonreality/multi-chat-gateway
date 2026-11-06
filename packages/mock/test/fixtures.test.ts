import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CATALOG, CHANNELS, CONTACTS, CONVERSATIONS, PIPELINE_STAGES, PROJECTS } from "../src/fixtures";

const uuid = z.string().uuid();

describe("fixtures", () => {
  it("tienen entre 20 y 40 contactos, con varios segmentos y dos organizaciones", () => {
    expect(CONTACTS.length).toBeGreaterThanOrEqual(20);
    expect(CONTACTS.length).toBeLessThanOrEqual(40);
    expect(new Set(CONTACTS.map((c) => c.segment)).size).toBeGreaterThanOrEqual(3);
    expect(new Set(CONTACTS.map((c) => c.organizationId)).size).toBe(2);
  });

  it("tienen unos 100 productos con precios en unidades menores (enteros)", () => {
    expect(CATALOG).toHaveLength(100);
    for (const item of CATALOG) {
      expect(typeof item.priceMinor).toBe("bigint");
      expect(item.unit).toBeTruthy();
    }
  });

  it("tienen pipeline, proyectos y conversaciones de la organización de prueba", () => {
    expect(PIPELINE_STAGES.length).toBeGreaterThanOrEqual(4);
    expect(PROJECTS.length).toBeGreaterThanOrEqual(1);
    expect(CONVERSATIONS.length).toBeGreaterThanOrEqual(1);
    for (const conv of CONVERSATIONS) {
      expect(conv.channelId).toBe(CHANNELS[0]!.id);
    }
  });

  it("todos los identificadores son UUID válidos según el esquema de contratos", () => {
    const ids = [
      ...CONTACTS.map((c) => c.id),
      ...CONTACTS.map((c) => c.stageId).filter((x): x is string => !!x),
      ...CATALOG.map((c) => c.id),
      ...PIPELINE_STAGES.map((s) => s.id),
      ...PROJECTS.map((p) => p.id),
      ...CONVERSATIONS.map((c) => c.id),
      ...CHANNELS.map((c) => c.id),
    ];
    for (const id of ids) {
      expect(uuid.safeParse(id).success, id).toBe(true);
    }
  });
});
