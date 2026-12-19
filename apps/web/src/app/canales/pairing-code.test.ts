import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
  buildPairingCommand,
  decodePairingCode,
  encodePairingCode,
  escaparRutaShell,
  hashPairingToken,
  newPairingToken,
  pairingTokenMatches,
  pairingViewOf,
  rutaRepoDesdeEntorno,
  type PairingRecord,
} from "./pairing-code";

const record: PairingRecord = {
  organizationId: "org-1",
  tokenHash: hashPairingToken("tok"),
  expiresAt: "2026-12-02T10:30:00.000Z",
  usedAt: null,
};

describe("código de emparejamiento", () => {
  it("ida y vuelta conserva los campos", () => {
    const code = encodePairingCode({ u: "https://app.test", o: "org", g: "gw", t: "tok" });
    expect(decodePairingCode(code)).toEqual({ v: 1, u: "https://app.test", o: "org", g: "gw", t: "tok" });
  });

  it("rechaza códigos mal formados sin lanzar", () => {
    expect(decodePairingCode("no-es-base64-json")).toBeNull();
    expect(decodePairingCode(Buffer.from(JSON.stringify({ v: 2, u: "x", o: "x", g: "x", t: "x" })).toString("base64url"))).toBeNull();
    expect(decodePairingCode(Buffer.from(JSON.stringify({ v: 1, u: "x" })).toString("base64url"))).toBeNull();
  });

  it("compara el token contra el hash guardado", () => {
    const token = newPairingToken();
    expect(pairingTokenMatches(token, hashPairingToken(token))).toBe(true);
    expect(pairingTokenMatches("otro", hashPairingToken(token))).toBe(false);
  });

  it("el comando incluye el código y no pide editar variables", () => {
    const command = buildPairingCommand("CODIGO");
    expect(command).toContain("GATEWAY_PAIRING_CODE=CODIGO");
    expect(command).toContain("gateway-baileys");
  });

  it("sin ruta conocida el comando es el de siempre (sin cd)", () => {
    expect(buildPairingCommand("CODIGO", null)).toBe("env GATEWAY_PAIRING_CODE=CODIGO pnpm --filter gateway-baileys dev");
  });

  it("con ruta conocida el comando entra primero en la carpeta del repositorio", () => {
    expect(buildPairingCommand("CODIGO", "/home/ana/mcg")).toBe(
      "cd '/home/ana/mcg' && env GATEWAY_PAIRING_CODE=CODIGO pnpm --filter gateway-baileys dev",
    );
  });

  it("calcula el estado del emparejamiento", () => {
    const before = new Date("2026-12-02T10:00:00.000Z");
    const after = new Date("2026-12-02T11:00:00.000Z");
    expect(pairingViewOf(null, before)).toEqual({ kind: "none" });
    expect(pairingViewOf(record, before)).toEqual({ kind: "pending", expiresAt: record.expiresAt });
    expect(pairingViewOf(record, after)).toEqual({ kind: "expired" });
    expect(pairingViewOf({ ...record, usedAt: "2026-12-02T10:05:00.000Z" }, after)).toEqual({ kind: "used" });
  });
});

describe("ruta del repositorio (D-17)", () => {
  it("lee MCG_REPO_DIR solo si es una ruta absoluta", () => {
    expect(rutaRepoDesdeEntorno({ MCG_REPO_DIR: "/home/ana/mcg" })).toBe("/home/ana/mcg");
    expect(rutaRepoDesdeEntorno({ MCG_REPO_DIR: "  /home/ana/mcg  " })).toBe("/home/ana/mcg");
    expect(rutaRepoDesdeEntorno({ MCG_REPO_DIR: "relativa/mcg" })).toBeNull();
    expect(rutaRepoDesdeEntorno({ MCG_REPO_DIR: "" })).toBeNull();
    expect(rutaRepoDesdeEntorno({})).toBeNull();
  });

  it("escapa comillas simples y espacios entre comillas", () => {
    expect(escaparRutaShell("/home/ana/Mis Proyectos")).toBe("'/home/ana/Mis Proyectos'");
    expect(escaparRutaShell("/home/ana/it's here")).toBe("'/home/ana/it'\\''s here'");
  });

  it("la ruta escapada llega intacta a bash, incluso con comillas, espacios y $", () => {
    const ruta = "/tmp/Mi carpeta/it's $HOME \"x\"";
    const salida = spawnSync("bash", ["-c", `printf %s ${escaparRutaShell(ruta)}`], { encoding: "utf8" });
    expect(salida.status).toBe(0);
    expect(salida.stdout).toBe(ruta);
  });
});
