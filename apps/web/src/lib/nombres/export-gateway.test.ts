import { describe, expect, it } from "vitest";
import { claveCoincideConExport, exportarNombresGateway, hashIdentificador, leerExportNombres } from "./export-gateway";

const CLAVE = "clave-de-prueba-de-16-o-mas";
const JID_ANA = "573000000007@s.whatsapp.net";

describe("export de nombres del gateway", () => {
  it("exporta solo nombres reales: handles, '(sin nombre)' y números se omiten", () => {
    const { exportados, omitidos } = exportarNombresGateway(
      [
        { jid: JID_ANA, name: "Ana", source: "push_name" },
        { jid: "573000000008@s.whatsapp.net", name: "@handle", source: "push_name" },
        { jid: "573000000009@s.whatsapp.net", name: "(sin nombre)", source: "address_book" },
        { jid: "573000000010@s.whatsapp.net", name: "+57 300 1234567", source: "address_book" },
      ],
      CLAVE,
    );

    expect(exportados).toBe(1);
    expect(omitidos).toBe(3);
  });

  it("el texto exportado no contiene los identificadores en claro", () => {
    const { texto } = exportarNombresGateway([{ jid: JID_ANA, name: "Ana", source: "push_name" }], CLAVE);

    // Línea de control + un nombre.
    expect(texto.trim().split("\n")).toHaveLength(2);
    expect(texto).not.toContain("573000000007");
    expect(texto).not.toContain("@s.whatsapp.net");
  });

  it("el hash depende de la clave: misma clave, mismo hash; otra clave, otro hash", () => {
    expect(hashIdentificador(CLAVE, JID_ANA)).toBe(hashIdentificador(CLAVE, JID_ANA));
    expect(hashIdentificador(CLAVE, JID_ANA)).not.toBe(hashIdentificador("otra-clave-de-prueba-16", JID_ANA));
    expect(hashIdentificador(CLAVE, JID_ANA)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("la línea de control del export confirma la clave: la clave correcta coincide y otra no", () => {
    const { texto } = exportarNombresGateway([{ jid: JID_ANA, name: "Ana", source: "push_name" }], CLAVE);

    const { control } = leerExportNombres(texto);

    expect(claveCoincideConExport(CLAVE, control)).toBe(true);
    expect(claveCoincideConExport("otra-clave-de-prueba-16", control)).toBe(false);
    expect(claveCoincideConExport(CLAVE, null)).toBe(false);
  });

  it("leer el export recupera el nombre por hash; las líneas inválidas se cuentan y no entran", () => {
    const { texto } = exportarNombresGateway([{ jid: JID_ANA, name: "Ana", source: "push_name" }], CLAVE);

    const { nombres, lineasInvalidas } = leerExportNombres(
      `${texto}no es json\n{"h":"abc","nombre":"@handle"}\n`,
    );

    expect(nombres.get(hashIdentificador(CLAVE, JID_ANA))).toBe("Ana");
    expect(nombres.size).toBe(1);
    expect(lineasInvalidas).toBe(2);
  });
});
