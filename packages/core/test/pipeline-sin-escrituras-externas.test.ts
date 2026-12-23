import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { escanearEscriturasExternas } from "./escrituras-externas";

/* D9 (D49, §5) y unidad 6 de F3 de docs/diseno-pipeline.md: ningún script fuera del pipeline escribe en la base.
   Las excepciones son las de la misión y cada una tiene su razón. El detector marca exactamente estas seis. */

const RAIZ = fileURLToPath(new URL("../../../", import.meta.url));

const EXCEPCIONES: Readonly<Record<string, string>> = {
  "scripts/launcher/cuentas.sh": "administración de cuentas: contraseñas y sesiones, no sincronización (D49, D55)",
  "scripts/rotate-master-key.ts": "excepción de seguridad: re-cifra las filas de secrets con la clave nueva (D49, D55)",
  "apps/web/scripts/launcher-bootstrap.ts": "arranque del lanzador: crea la organización en PGlite (D49)",
  "packages/db/scripts/migrate.ts": "migraciones (D39)",
  "packages/db/scripts/run-seed.ts": "seed de desarrollo (D39)",
  "packages/db/scripts/reparar-orden.ts":
    "reparación de emergencia del orden del historial (D106, D131, D135): importa la base, pero escribe solo por el caso de uso repararOrdenHistorial de core (R6); sin --aplicar no escribe y con --aplicar registra su uso",
};

describe("pipeline-sin-escrituras-externas", () => {
  const hallazgos = escanearEscriturasExternas(RAIZ);

  it("ningún script fuera de la lista de excepciones escribe en la base", () => {
    const fuera = hallazgos
      .filter((h) => !(h.ruta in EXCEPCIONES))
      .map((h) => `${h.ruta}: ${h.motivos.join("; ")}`);
    expect(fuera).toEqual([]);
  });

  it("cada excepción existe y sigue siendo escritora (sin excepciones huérfanas)", () => {
    for (const ruta of Object.keys(EXCEPCIONES)) expect(existsSync(join(RAIZ, ruta)), ruta).toBe(true);
    expect(hallazgos.map((h) => h.ruta).sort()).toEqual(Object.keys(EXCEPCIONES).sort());
  });
});

describe("detector de escrituras externas (controles con ficheros temporales)", () => {
  const raiz = mkdtempSync(join(tmpdir(), "escrituras-externas-"));
  afterAll(() => rmSync(raiz, { recursive: true, force: true }));

  const escribir = (ruta: string, texto: string) => {
    mkdirSync(dirname(join(raiz, ruta)), { recursive: true });
    writeFileSync(join(raiz, ruta), texto);
  };

  escribir("scripts/escribe-con-api.ts", 'import { createLiveContainer } from "@agency/db";\n');
  escribir("scripts/escribe-sql.mjs", 'await pg.query("DELETE FROM session WHERE user_id = $1", [id]);\n');
  escribir("scripts/almacen.ts", 'import { HistoryStore } from "../apps/gateway-baileys/src/history/store";\n');
  escribir("packages/nuevo/scripts/relativo.ts", 'import { conectar } from "../../db/src/connection";\n');
  escribir("scripts/plantilla.mjs", "await tx.query(`delete from ${tabla}`);\n");
  escribir("scripts/lectura.mjs", 'const r = await pg.query("SELECT COUNT(*) FROM session");\n');
  escribir("scripts/mensaje.sh", 'pnpm --filter @agency/db db:migrate\nsqlite3 "$tmp" "PRAGMA journal_mode = DELETE;"\n');
  escribir("apps/web/src/no-es-script.ts", 'import { createLiveContainer } from "@agency/db";\n');

  it("marca la importación de la base, el acceso al almacén y el SQL de escritura; no marca lectura ni texto suelto", () => {
    expect(escanearEscriturasExternas(raiz).map((h) => h.ruta)).toEqual([
      "packages/nuevo/scripts/relativo.ts",
      "scripts/almacen.ts",
      "scripts/escribe-con-api.ts",
      "scripts/escribe-sql.mjs",
      "scripts/plantilla.mjs",
    ]);
  });
});
