import { describe, expect, it } from "vitest";
import { schema } from "../src";

describe("db: esquema Drizzle", () => {
  it("exporta todas las tablas definidas", () => {
    expect(schema).toBeDefined();
    expect(schema.organizations).toBeDefined();
    expect(schema.conversations).toBeDefined();
    expect(schema.messages).toBeDefined();
    expect(schema.outbox).toBeDefined();
    expect(schema.inboundEvents).toBeDefined();
    expect(schema.catalogItems).toBeDefined();
    expect(schema.secrets).toBeDefined();
    expect(schema.aiRuns).toBeDefined();
    expect(schema.pipelineStages).toBeDefined();
    expect(schema.projects).toBeDefined();
    expect(schema.channels).toBeDefined();
    expect(schema.installation).toBeDefined();
    expect(schema.appSettings).toBeDefined();
  });
});
