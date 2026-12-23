import { describe, expect, it } from "vitest";
import { lineaAuditoriaReparacion, type InformeReparacionOrden } from "../src/reparacion-orden-historial";

/* Registro de uso de db:reparar-orden (excepción de emergencia de R6): una línea JSON con el alcance, sin datos de chats. */

function informe(dryRun: boolean): Pick<InformeReparacionOrden, "dryRun" | "reparacion"> {
  return {
    dryRun,
    reparacion: [
      {
        organizationId: "00000000-0000-4000-8000-000000000001",
        dryRun,
        chats: 3,
        chatsCorregidos: 1,
        mensajesRenumerados: 4,
        occurredAtRellenados: 2,
        lastSeqCorregidos: 1,
        lastMessageAtCorregidos: 1,
        fallidos: 0,
      },
    ],
  };
}

describe("registro de uso de db:reparar-orden", () => {
  it("una línea JSON con fecha, base, si se aplicó, alcance y totales; sin identificadores de chat", () => {
    const linea = lineaAuditoriaReparacion(informe(false), {
      fecha: new Date("2026-12-22T10:00:00.000Z"),
      base: "pglite",
    });
    expect(linea.includes("\n")).toBe(false);
    expect(JSON.parse(linea)).toEqual({
      evento: "reparar-orden.uso",
      fecha: "2026-12-22T10:00:00.000Z",
      base: "pglite",
      aplicado: true,
      alcance: "todas las organizaciones",
      organizaciones: 1,
      mensajesRenumerados: 4,
      occurredAtRellenados: 2,
      lastSeqCorregidos: 1,
      lastMessageAtCorregidos: 1,
      fallidos: 0,
    });
  });

  it("dry-run queda marcado como no aplicado y con el alcance de una organización", () => {
    const org = "00000000-0000-4000-8000-000000000001";
    const parsed = JSON.parse(
      lineaAuditoriaReparacion(informe(true), { fecha: new Date(0), base: "postgres", organizationId: org }),
    ) as Record<string, unknown>;
    expect(parsed.aplicado).toBe(false);
    expect(parsed.alcance).toBe("una organización");
    expect(JSON.stringify(parsed)).not.toContain(org);
  });
});
