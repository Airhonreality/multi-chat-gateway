/**
 * Punto de entrada de `pnpm agentes`: configura agentes, flujos, herramientas y proveedores desde la
 * terminal, por los mismos casos de uso y servicios que la app. Ayuda: `pnpm agentes --ayuda`.
 *
 * Entorno: DATABASE_URL y ENCRYPTION_MASTER_KEY, del entorno o de .env.local en la raíz del repo
 * (mismo origen que la app y `pnpm secrets:set`). Las claves nunca se pasan como argumento ni se
 * imprimen. Opcional: AGENTES_MCP_COMANDOS (lista blanca de comandos stdio, separados por comas).
 *
 * Códigos de salida: 0 éxito, 2 uso incorrecto, 3 validación o plan con errores, 4 infraestructura,
 * 5 no encontrado.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ejecutarCli } from "./agentes/ejecutar";
import { abrirContexto, cargarEntornoLocal } from "./agentes/contexto";
import { ocultarValores } from "./agentes/cli";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const entorno: Record<string, string | undefined> = { ...process.env };
cargarEntornoLocal(path.join(REPO_ROOT, ".env.local"), entorno);

const escritor = {
  out: (linea: string) => console.log(linea),
  err: (linea: string) => console.error(linea),
};

ejecutarCli(process.argv.slice(2), { entorno, abrir: abrirContexto, escritor }).then(
  (codigo) => {
    process.exitCode = codigo;
  },
  (error: unknown) => {
    // Último recurso: errores no previstos. El mensaje se acota para no volcar datos de conexión.
    const texto = error instanceof Error ? error.message : "error desconocido";
    const sensibles = [entorno.DATABASE_URL, entorno.ENCRYPTION_MASTER_KEY].filter((v): v is string => typeof v === "string");
    escritor.err(`Error INFRAESTRUCTURA: ${ocultarValores(texto, sensibles)}`);
    process.exitCode = 4;
  },
);
