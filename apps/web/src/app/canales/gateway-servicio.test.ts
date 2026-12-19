import { describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { NOMBRE_UNIDAD_GATEWAY, rutaUnidadGateway, servicioGatewayInstalado, systemctlUsuario } from "./gateway-servicio";

describe("servicio del gateway (systemd --user)", () => {
  it("la ruta de la unidad sigue la del instalador (MCG_INSTALL_PREFIX o HOME)", () => {
    expect(rutaUnidadGateway({ MCG_INSTALL_PREFIX: "/tmp/x" })).toBe(
      path.join("/tmp/x", ".config", "systemd", "user", NOMBRE_UNIDAD_GATEWAY),
    );
    expect(rutaUnidadGateway({})).toBe(path.join(os.homedir(), ".config", "systemd", "user", NOMBRE_UNIDAD_GATEWAY));
  });

  it("detecta si la unidad está instalada", async () => {
    const prefijo = mkdtempSync(path.join(os.tmpdir(), "mcg-svc-"));
    try {
      expect(await servicioGatewayInstalado({ MCG_INSTALL_PREFIX: prefijo })).toBe(false);
      mkdirSync(path.join(prefijo, ".config", "systemd", "user"), { recursive: true });
      writeFileSync(path.join(prefijo, ".config", "systemd", "user", NOMBRE_UNIDAD_GATEWAY), "[Unit]\n");
      expect(await servicioGatewayInstalado({ MCG_INSTALL_PREFIX: prefijo })).toBe(true);
    } finally {
      rmSync(prefijo, { recursive: true, force: true });
    }
  });

  it("llama a systemctl --user restart / stop con la unidad y devuelve el error de systemd", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "mcg-systemctl-"));
    try {
      const log = path.join(dir, "llamadas.log");
      const stub = path.join(dir, "systemctl");
      writeFileSync(
        stub,
        `#!/usr/bin/env bash\necho "$*" >>"${log}"\nif [[ "$2" == "stop" ]]; then echo "fallo simulado" >&2; exit 5; fi\nexit 0\n`,
      );
      chmodSync(stub, 0o755);
      const env = { MCG_SYSTEMCTL: stub };
      expect(await systemctlUsuario("restart", env)).toEqual({ ok: true });
      const parada = await systemctlUsuario("stop", env);
      expect(parada.ok).toBe(false);
      expect(!parada.ok && parada.error).toContain("fallo simulado");
      const registro = readFileSync(log, "utf8").trim().split("\n");
      expect(registro).toEqual([`--user restart ${NOMBRE_UNIDAD_GATEWAY}`, `--user stop ${NOMBRE_UNIDAD_GATEWAY}`]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
