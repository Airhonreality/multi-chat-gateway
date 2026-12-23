import { describe, expect, it } from "vitest";
import { strings } from "@/lib/strings";
import {
  lineaDeSincronizacion,
  textoLineaSincronizacion,
  type ImportacionLinea,
  type LineaSincronizacion,
  type RegistroLinea,
} from "./sincronizacion-vista";

const S = strings.canales.sync;

function importacion(state: ImportacionLinea["state"], extra: Partial<ImportacionLinea> = {}): ImportacionLinea {
  return { state, chatsTotal: 10, chatsComplete: 4, queueDead: 0, ...extra };
}

const OK: RegistroLinea = { ok: true, tiempo: "un momento" };
const FALLO_ANTIGUO: RegistroLinea = { ok: false, tiempo: "2 min" };

describe("lineaDeSincronizacion (estado actual de la importación manda)", () => {
  it("importando: muestra el progreso, no un fallo, aunque el último registro sea fallido", () => {
    const linea = lineaDeSincronizacion(importacion("importing"), FALLO_ANTIGUO);
    expect(linea).toEqual({ tipo: "importando", porcentaje: 40 });
    expect(textoLineaSincronizacion(linea)).toBe("Importando el historial: 40 %.");
  });

  it("pendiente: también muestra progreso (0 % si nada se ha completado)", () => {
    expect(lineaDeSincronizacion(importacion("pending", { chatsComplete: 0 }), null)).toEqual({ tipo: "importando", porcentaje: 0 });
  });

  it("pausada: aviso de reanudar, sin fallo", () => {
    const linea = lineaDeSincronizacion(importacion("paused"), FALLO_ANTIGUO);
    expect(linea).toEqual({ tipo: "pausada" });
    expect(textoLineaSincronizacion(linea)).toBe(S.importacionPausada);
  });

  it("reanudar: pasa de pausada a importando sin arrastrar el aviso anterior", () => {
    const antes = lineaDeSincronizacion(importacion("paused"), OK);
    const despues = lineaDeSincronizacion(importacion("importing"), OK);
    expect(antes.tipo).toBe("pausada");
    expect(despues.tipo).toBe("importando");
  });

  it("con errores: cuenta los mensajes fallidos y dice qué hacer", () => {
    const linea = lineaDeSincronizacion(importacion("failed", { queueDead: 3 }), OK);
    expect(linea).toEqual({ tipo: "con_errores", fallidos: 3 });
    expect(textoLineaSincronizacion(linea)).toBe(
      "3 mensajes del historial no se importaron. Usa «Reintentar fallidos» en el panel del historial.",
    );
  });

  it("con errores sin mensajes fallidos concretos: texto general, sin inventar cifra", () => {
    const linea = lineaDeSincronizacion(importacion("failed", { queueDead: 0 }), null);
    expect(linea).toEqual({ tipo: "con_errores", fallidos: 0 });
    expect(textoLineaSincronizacion(linea)).toBe(S.conErroresSinDetalle);
  });
});

describe("lineaDeSincronizacion (sin importación activa: último registro)", () => {
  it("historial completo y registro correcto: sincronizado con su hora", () => {
    const linea = lineaDeSincronizacion(importacion("complete"), { ok: true, tiempo: "5 min" });
    expect(linea).toEqual({ tipo: "sincronizado", tiempo: "5 min" });
    expect(textoLineaSincronizacion(linea)).toBe("Sincronizado hace 5 min");
  });

  it("registro fallido sin importación en curso: dice la última comprobación, no «No se pudo sincronizar»", () => {
    const linea = lineaDeSincronizacion(null, FALLO_ANTIGUO);
    expect(linea).toEqual({ tipo: "comprobacion_anterior", tiempo: "2 min" });
    const texto = textoLineaSincronizacion(linea);
    expect(texto).toBe("Última comprobación hace 2 min. Pulsa «Sincronizar» para repetirla.");
    expect(texto).not.toContain("No se pudo");
  });

  it("sin importación ni registro: todavía no sincronizado", () => {
    const linea = lineaDeSincronizacion(null, null);
    expect(linea).toEqual({ tipo: "nunca" });
    expect(textoLineaSincronizacion(linea)).toBe(S.nunca);
  });

  it("historial parcial no es un fallo de sincronización: manda el registro", () => {
    expect(lineaDeSincronizacion(importacion("partial"), OK)).toEqual({ tipo: "sincronizado", tiempo: "un momento" });
  });
});

describe("textoLineaSincronizacion (nunca dice «No se pudo sincronizar» sin motivo)", () => {
  const todas: LineaSincronizacion[] = [
    { tipo: "importando", porcentaje: 12 },
    { tipo: "pausada" },
    { tipo: "con_errores", fallidos: 0 },
    { tipo: "con_errores", fallidos: 2 },
    { tipo: "sincronizado", tiempo: "un momento" },
    { tipo: "comprobacion_anterior", tiempo: "un momento" },
    { tipo: "nunca" },
  ];

  it("ninguna línea usa el texto de fallo genérico ni el antiguo «Revisa el motivo»", () => {
    for (const linea of todas) {
      const texto = textoLineaSincronizacion(linea);
      expect(texto).not.toContain("No se pudo sincronizar");
      expect(texto).not.toContain("Revisa el motivo");
    }
  });

  it("rellena las cifras y el tiempo en el texto", () => {
    expect(textoLineaSincronizacion({ tipo: "importando", porcentaje: 12 })).toContain("12 %");
    expect(textoLineaSincronizacion({ tipo: "con_errores", fallidos: 2 })).toContain("2 mensajes");
  });
});
