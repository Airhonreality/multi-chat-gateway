import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  borrarMarcaParadaManual,
  hayParadaManual,
  MARCA_PARADA_MANUAL,
  puedeArrancarseAutomaticamente,
  rutaMarcaParadaManual,
} from "./parada-manual";

// Mismo formato que escribe multichatgateway.sh --stop (registrar_y_marcar_parada).
const MARCA_DEL_LANZADOR = `{"fecha":"2026-12-14T21:05:00+0100","origen":"launcher --stop","motivo":"parada manual pedida con multichatgateway.sh --stop"}\n`;

describe("parada manual del gateway (marca del lanzador)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcg-parada-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("(a) bloquea el arranque automático cuando el lanzador dejó la marca de --stop", async () => {
    await fs.writeFile(path.join(dir, MARCA_PARADA_MANUAL), MARCA_DEL_LANZADOR);

    expect(await hayParadaManual(dir)).toBe(true);
    expect(await puedeArrancarseAutomaticamente(dir)).toBe(false);
  });

  it("(b) permite el arranque automático sin marca (también sin carpeta de estado)", async () => {
    expect(await hayParadaManual(dir)).toBe(false);
    expect(await puedeArrancarseAutomaticamente(dir)).toBe(true);
    expect(await puedeArrancarseAutomaticamente("")).toBe(true);
    expect(rutaMarcaParadaManual("")).toBeNull();
  });

  it("(c) el arranque manual ('Conectar WhatsApp') borra la marca y deja de bloquear", async () => {
    await fs.writeFile(path.join(dir, MARCA_PARADA_MANUAL), MARCA_DEL_LANZADOR);
    expect(await puedeArrancarseAutomaticamente(dir)).toBe(false);

    await borrarMarcaParadaManual(dir);

    await expect(fs.access(path.join(dir, MARCA_PARADA_MANUAL))).rejects.toThrow();
    expect(await puedeArrancarseAutomaticamente(dir)).toBe(true);
  });

  it("borrar sin marca no falla", async () => {
    await expect(borrarMarcaParadaManual(dir)).resolves.toBeUndefined();
    await expect(borrarMarcaParadaManual("")).resolves.toBeUndefined();
  });
});
