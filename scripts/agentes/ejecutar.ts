/*
 * Orquestación de `pnpm agentes`: analiza, muestra ayuda, abre las dependencias, ejecuta la acción
 * del grupo y traduce el resultado o el error a salida y código de salida. Recibe `abrir` inyectable:
 * en producción es `abrirContexto`; en las pruebas, dependencias falsas.
 */
import {
  analizarArgumentos,
  escribirError,
  escribirResultado,
  EXIT,
  traducirError,
  type Escritor,
  type ExitCode,
} from "./cli";
import { ayudaAccion, ayudaGeneral, ayudaGrupo, GRUPOS } from "./catalogo";
import type { Dependencias } from "./contexto";
import { ejecutarProveedores } from "./grupos/proveedores";
import { ejecutarAgentes } from "./grupos/agentes";
import { ejecutarFlujos } from "./grupos/flujos";
import { ejecutarHerramientas } from "./grupos/herramientas";
import { ejecutarAplicar } from "./grupos/aplicar";
import type { Ejecutor } from "./grupos/comun";

export interface OpcionesEjecucion {
  entorno: Readonly<Record<string, string | undefined>>;
  abrir: (entorno: Readonly<Record<string, string | undefined>>) => Promise<{ deps: Dependencias; cerrar: () => Promise<void> }>;
  escritor: Escritor;
}

const EJECUTORES: Record<string, Ejecutor> = {
  proveedores: ejecutarProveedores,
  agentes: ejecutarAgentes,
  flujos: ejecutarFlujos,
  herramientas: ejecutarHerramientas,
  aplicar: ejecutarAplicar,
};

export async function ejecutarCli(argv: readonly string[], opciones: OpcionesEjecucion): Promise<ExitCode> {
  const { escritor } = opciones;
  const json = argv.includes("--json");
  const analisis = analizarArgumentos(argv, GRUPOS);

  if (analisis.tipo === "ayuda") {
    const texto = textoAyuda(analisis.grupo, analisis.accion);
    if (analisis.explicita) {
      escritor.out(texto);
      return EXIT.OK;
    }
    escritor.err(texto);
    return EXIT.USO;
  }

  if (analisis.tipo === "error") {
    escribirError({ salida: EXIT.USO, codigo: "USO", mensaje: analisis.mensaje, problemas: [] }, json, escritor);
    return EXIT.USO;
  }

  const grupo = analisis.grupo;
  const accion = analisis.accion;
  const ejecutor = EJECUTORES[grupo];
  if (!ejecutor) {
    escribirError({ salida: EXIT.USO, codigo: "USO", mensaje: `Grupo sin ejecutor: ${grupo}`, problemas: [] }, json, escritor);
    return EXIT.USO;
  }

  // Valores que nunca deben salir en un mensaje de error: la URL de la base y la clave maestra.
  const sensibles = [opciones.entorno.DATABASE_URL, opciones.entorno.ENCRYPTION_MASTER_KEY].filter(
    (v): v is string => typeof v === "string",
  );

  let contexto: { deps: Dependencias; cerrar: () => Promise<void> };
  try {
    contexto = await opciones.abrir(opciones.entorno);
  } catch (error) {
    const traducido = traducirError(error, sensibles);
    escribirError(traducido, json, escritor, grupo, accion);
    return traducido.salida;
  }

  try {
    const resultado = await ejecutor(accion, { posicionales: analisis.posicionales, opciones: analisis.opciones }, contexto.deps);
    escribirResultado(resultado, json, escritor);
    return resultado.salida;
  } catch (error) {
    const traducido = traducirError(error, sensibles);
    escribirError(traducido, json, escritor, grupo, accion);
    return traducido.salida;
  } finally {
    await contexto.cerrar().catch(() => undefined);
  }
}

function textoAyuda(grupoNombre: string | null, accionNombre: string | null): string {
  if (grupoNombre === null) return ayudaGeneral();
  const grupo = GRUPOS.find((g) => g.nombre === grupoNombre);
  if (!grupo) return ayudaGeneral();
  if (accionNombre === null) return ayudaGrupo(grupo);
  const accion = grupo.acciones.find((a) => a.nombre === accionNombre);
  return accion ? ayudaAccion(grupo, accion) : ayudaGrupo(grupo);
}
