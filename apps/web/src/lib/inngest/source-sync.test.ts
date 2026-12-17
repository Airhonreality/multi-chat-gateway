import { NonRetriableError } from "inngest";
import { describe, expect, it, vi } from "vitest";
import type { AppRuntime } from "@/lib/runtime";
import { runSourceSyncForRuntime, SOURCE_SYNC_NOT_CONNECTED, SourceSyncNotConnectedError } from "./source-sync";

/* source-sync de Inngest: en live no debe ejecutar los fixtures contra la base real ni devolver un
   resumen falso. En mock sí usa el caso de uso con fixtures (sustituto de desarrollo y pruebas). */

const INPUT = { sourceId: "fuente-1", forceFull: false };
const FIXTURE_SUMMARY = { ok: 3, invalid: 0, skipped: 0 };

const liveRuntime = { mode: "live", container: { marker: "live" } } as unknown as AppRuntime;
const mockRuntime = { mode: "mock", container: { marker: "mock" } } as unknown as AppRuntime;

describe("source-sync por modo", () => {
  it("live: no llama al sustituto de fixtures y falla de forma explícita", async () => {
    const fixtureSync = vi.fn(async () => FIXTURE_SUMMARY);

    const outcome = await runSourceSyncForRuntime(liveRuntime, INPUT, fixtureSync).catch((error: unknown) => error);

    expect(fixtureSync).not.toHaveBeenCalled();
    expect(outcome).toBeInstanceOf(SourceSyncNotConnectedError);
    expect((outcome as SourceSyncNotConnectedError).code).toBe(SOURCE_SYNC_NOT_CONNECTED);
  });

  it("live: el fallo no se reintenta (NonRetriableError de Inngest) y no devuelve ningún resumen", async () => {
    const fixtureSync = vi.fn(async () => FIXTURE_SUMMARY);

    const promise = runSourceSyncForRuntime(liveRuntime, INPUT, fixtureSync);

    await expect(promise).rejects.toBeInstanceOf(NonRetriableError);
    await expect(promise).rejects.toThrow(/No se sincronizó nada/);
    expect(fixtureSync).not.toHaveBeenCalled();
  });

  it("mock: usa el sustituto de fixtures con el contenedor y la entrada, y devuelve su resultado", async () => {
    const fixtureSync = vi.fn(async () => FIXTURE_SUMMARY);

    const result = await runSourceSyncForRuntime(mockRuntime, INPUT, fixtureSync);

    expect(fixtureSync).toHaveBeenCalledTimes(1);
    expect(fixtureSync).toHaveBeenCalledWith(mockRuntime.container, INPUT);
    expect(result).toEqual(FIXTURE_SUMMARY);
  });

  it("mock: un error del sustituto se propaga sin convertirse en éxito", async () => {
    const fixtureSync = vi.fn(async () => {
      throw new Error("fallo del fixture");
    });

    await expect(runSourceSyncForRuntime(mockRuntime, INPUT, fixtureSync)).rejects.toThrow("fallo del fixture");
  });
});
