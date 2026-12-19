import { promises as fs } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  detenerWhatsApp,
  ERROR_SIN_GATEWAY,
  ERROR_SIN_SESION,
  MOTIVO_DETENCION,
  MOTIVO_REINICIO,
  reiniciarWhatsApp,
  textoNoSePudo,
  type DepsControlGateway,
} from "./gateway-control";
import { escribirMarcaParadaManual, hayParadaManual, borrarMarcaParadaManual } from "./parada-manual";

/** Dependencias falsas que anotan el orden de cada llamada. */
function depsFalsos(over: Partial<DepsControlGateway> = {}) {
  const llamadas: string[] = [];
  const deps: DepsControlGateway = {
    hayGateway: async () => {
      llamadas.push("hayGateway");
      return true;
    },
    hayConfiguracionGuardada: async () => {
      llamadas.push("hayConfiguracionGuardada");
      return true;
    },
    parar: async (motivo) => {
      llamadas.push(`parar:${motivo}`);
      return { ok: true };
    },
    escribirMarca: async (motivo) => {
      llamadas.push(`escribirMarca:${motivo}`);
    },
    borrarMarca: async () => {
      llamadas.push("borrarMarca");
    },
    arrancar: async () => {
      llamadas.push("arrancar");
      return { ok: true };
    },
    ...over,
  };
  return { deps, llamadas };
}

describe("reiniciar WhatsApp (orden y motivos)", () => {
  it("para, quita la marca y arranca, en ese orden, sin pedir QR", async () => {
    const { deps, llamadas } = depsFalsos();
    const resultado = await reiniciarWhatsApp(deps);

    expect(resultado).toEqual({ ok: true, accion: "reiniciar" });
    expect(llamadas).toEqual([
      "hayGateway",
      "hayConfiguracionGuardada",
      `parar:${MOTIVO_REINICIO}`,
      "borrarMarca",
      "arrancar",
    ]);
  });

  it("sin gateway no para ni arranca", async () => {
    const { deps, llamadas } = depsFalsos({ hayGateway: async () => false });
    expect(await reiniciarWhatsApp(deps)).toEqual({ ok: false, accion: "reiniciar", error: ERROR_SIN_GATEWAY });
    expect(llamadas).toEqual([]);
  });

  it("sin sesión guardada no para ni arranca, y explica cómo conectar", async () => {
    const { deps, llamadas } = depsFalsos({ hayConfiguracionGuardada: async () => false });
    const resultado = await reiniciarWhatsApp(deps);
    expect(resultado).toEqual({ ok: false, accion: "reiniciar", error: ERROR_SIN_SESION });
    expect(llamadas).not.toContain("arrancar");
    expect(llamadas.some((l) => l.startsWith("parar"))).toBe(false);
  });

  it("si la parada falla, no arranca y devuelve su motivo", async () => {
    const { deps, llamadas } = depsFalsos({
      parar: async () => ({ ok: false, error: "WhatsApp no se detuvo a tiempo." }),
    });
    const resultado = await reiniciarWhatsApp(deps);
    expect(resultado).toEqual({ ok: false, accion: "reiniciar", error: "WhatsApp no se detuvo a tiempo." });
    expect(llamadas).not.toContain("arrancar");
    expect(llamadas).not.toContain("borrarMarca");
  });

  it("si el arranque falla, devuelve el motivo del arranque", async () => {
    const { deps } = depsFalsos({
      arrancar: async () => ({ ok: false, error: "No se pudo arrancar WhatsApp. Revisa que pnpm esté instalado y vuelve a intentarlo." }),
    });
    expect(await reiniciarWhatsApp(deps)).toEqual({
      ok: false,
      accion: "reiniciar",
      error: "No se pudo arrancar WhatsApp. Revisa que pnpm esté instalado y vuelve a intentarlo.",
    });
  });
});

describe("detener WhatsApp (orden y motivos)", () => {
  it("escribe la marca antes de parar y no arranca nada", async () => {
    const { deps, llamadas } = depsFalsos();
    expect(await detenerWhatsApp(deps)).toEqual({ ok: true, accion: "detener" });
    expect(llamadas).toEqual(["hayGateway", `escribirMarca:${MOTIVO_DETENCION}`, `parar:${MOTIVO_DETENCION}`]);
    expect(llamadas).not.toContain("arrancar");
  });

  it("si la parada falla, quita la marca y devuelve el motivo (el gateway sigue en marcha)", async () => {
    const { deps, llamadas } = depsFalsos({
      parar: async () => ({ ok: false, error: "WhatsApp no se detuvo a tiempo." }),
    });
    expect(await detenerWhatsApp(deps)).toEqual({ ok: false, accion: "detener", error: "WhatsApp no se detuvo a tiempo." });
    expect(llamadas.indexOf("borrarMarca")).toBeGreaterThan(llamadas.indexOf("parar:" + MOTIVO_DETENCION));
  });

  it("sin gateway no escribe la marca", async () => {
    const { deps, llamadas } = depsFalsos({ hayGateway: async () => false });
    expect(await detenerWhatsApp(deps)).toEqual({ ok: false, accion: "detener", error: ERROR_SIN_GATEWAY });
    expect(llamadas).toEqual([]);
  });
});

describe("marca de parada manual con los botones (fichero real)", () => {
  let dir: string;

  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), "mcg-control-"));
  });

  afterEach(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("detener deja la marca con origen boton; reiniciar la quita", async () => {
    const deps: DepsControlGateway = {
      hayGateway: async () => true,
      hayConfiguracionGuardada: async () => true,
      parar: async () => ({ ok: true }),
      escribirMarca: async (motivo) => escribirMarcaParadaManual(dir, { fecha: "2026-12-14T10:00:00Z", origen: "boton", motivo }),
      borrarMarca: async () => borrarMarcaParadaManual(dir),
      arrancar: async () => ({ ok: true }),
    };

    expect(await detenerWhatsApp(deps)).toEqual({ ok: true, accion: "detener" });
    expect(await hayParadaManual(dir)).toBe(true);
    const contenido = JSON.parse(await fs.readFile(path.join(dir, "gateway-parada-manual.json"), "utf8"));
    expect(contenido).toMatchObject({ origen: "boton", motivo: MOTIVO_DETENCION });

    expect(await reiniciarWhatsApp(deps)).toEqual({ ok: true, accion: "reiniciar" });
    expect(await hayParadaManual(dir)).toBe(false);
  });
});

describe("textos de error", () => {
  it("antepone 'No se pudo: ' al motivo", () => {
    expect(textoNoSePudo("falta el lanzador.")).toBe("No se pudo: falta el lanzador.");
  });
});
