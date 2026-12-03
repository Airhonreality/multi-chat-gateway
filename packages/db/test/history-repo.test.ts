import { describe, expect, it } from "vitest";
import { HistoryImportState, HistoryContent } from "@agency/contracts";
import { openMigrated } from "./helpers";
import { historyRepositoryContract } from "./history-contract";
import * as schema from "../src/schema";

describe("historial: repositorio sobre PGlite", () => {
  historyRepositoryContract("contrato (PGlite)", {
    open: async () => {
      const client = await openMigrated();
      return { client, dispose: () => client.close() };
    },
  });

  it("los enums de la base coinciden con los del contrato", () => {
    expect([...schema.historyImportStateEnum.enumValues]).toEqual(HistoryImportState.options);
    for (const v of ["media", "contact", "poll", "system", "text", "location", "unsupported"]) {
      expect(schema.contentTypeEnum.enumValues).toContain(v);
    }
    expect(schema.authorTypeEnum.enumValues).toContain("device");
    expect(HistoryContent.options.map((o) => o.shape.type.value)).toEqual(
      expect.arrayContaining(["text", "media", "location", "contact", "poll", "system", "unsupported"]),
    );
  });
});
