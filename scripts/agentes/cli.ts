/*
 * Núcleo puro de `pnpm agentes`: análisis de argumentos, códigos de salida, formato de salida
 * (texto y JSON) y traducción de errores a código de salida. Sin E/S ni base de datos: así se prueba.
 *
 * Reglas:
 *  - Ningún valor de argumento se imprime si la opción no existe (un `--clave=...` mal puesto puede
 *    ser un secreto): los errores de opción citan solo el nombre de la opción.
 *  - Códigos: 0 éxito, 2 uso incorrecto, 3 validación o plan con errores, 4 infraestructura,
 *    5 no encontrado.
 *  - Con --json, cada resultado es un objeto JSON en una línea. Los errores también salen por la
 *    salida estándar, para que un agente de IA los pueda leer sin separar flujos.
 */
import { AgentesAdminError } from "../../packages/core/src/agents-admin/errors";

export const EXIT = {
  OK: 0,
  USO: 2,
  VALIDACION: 3,
  INFRAESTRUCTURA: 4,
  NO_ENCONTRADO: 5,
} as const;

export type ExitCode = (typeof EXIT)[keyof typeof EXIT];

/** Error de uso o de entrada controlada por la CLI (ruta de archivo, opción, valor inexistente). */
export class CliError extends Error {
  constructor(
    readonly codigo: string,
    mensaje: string,
    readonly salida: ExitCode,
    readonly problemas: ProblemaResumen[] = [],
  ) {
    super(mensaje);
    this.name = "CliError";
  }
}

export interface ProblemaResumen {
  codigo: string;
  mensaje: string;
}

/** Resultado de una acción: lo que se muestra y el código de salida. */
export interface Resultado {
  salida: ExitCode;
  /** Líneas para la salida en texto. */
  lineas: string[];
  /** Un objeto por resultado, para --json. Cada uno se escribe en una línea. */
  objetos: Array<Record<string, unknown>>;
}

/* ------------------------------------------------------------------ */
/*  Catálogo de comandos (lo usan el análisis y la ayuda)              */
/* ------------------------------------------------------------------ */

export interface OpcionDef {
  /** Nombre sin guiones, p. ej. "modelo" para --modelo. */
  nombre: string;
  /** "bandera" no lleva valor; "valor" lleva uno. */
  tipo: "bandera" | "valor";
  descripcion: string;
}

export interface AccionDef {
  nombre: string;
  /** Nombres de los argumentos posicionales obligatorios, en orden. */
  posicionales: string[];
  opciones: OpcionDef[];
  descripcion: string;
  ejemplos: string[];
}

export interface GrupoDef {
  nombre: string;
  descripcion: string;
  acciones: AccionDef[];
  /** Si true, el grupo es una sola acción y no lleva token de acción (p. ej. `aplicar <doc>`). */
  accionImplicita?: boolean;
}

/** Opciones globales: válidas en cualquier acción. */
export const OPCIONES_GLOBALES: OpcionDef[] = [
  { nombre: "json", tipo: "bandera", descripcion: "Salida JSON: un objeto por resultado, una línea cada uno." },
  { nombre: "ayuda", tipo: "bandera", descripcion: "Muestra la ayuda del grupo o de la acción." },
];

export type AnalisisArgumentos =
  | { tipo: "ayuda"; grupo: string | null; accion: string | null; explicita: boolean }
  | {
      tipo: "comando";
      grupo: string;
      accion: string;
      posicionales: string[];
      opciones: Record<string, string | true>;
      json: boolean;
    }
  | { tipo: "error"; mensaje: string };

/**
 * Analiza los argumentos contra el catálogo. Devuelve ayuda, un comando listo para ejecutar o un
 * error de uso. Nunca lanza.
 */
export function analizarArgumentos(argv: readonly string[], grupos: readonly GrupoDef[]): AnalisisArgumentos {
  const positional: string[] = [];
  const valores: Record<string, string | true> = {};
  let ayuda = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i] as string;
    if (token === "-h") {
      ayuda = true;
      continue;
    }
    if (!token.startsWith("--")) {
      positional.push(token);
      continue;
    }
    const igual = token.indexOf("=");
    const nombre = (igual === -1 ? token.slice(2) : token.slice(2, igual));
    if (nombre === "ayuda") {
      ayuda = true;
      continue;
    }
    if (nombre === "json") {
      if (igual !== -1) return { tipo: "error", mensaje: "La opción --json no lleva valor." };
      valores.json = true;
      continue;
    }
    // Las opciones de cada acción se validan después, con el catálogo de la acción. Aquí solo se
    // separan la bandera y su valor. El valor no se repite en ningún mensaje.
    if (igual !== -1) {
      valores[nombre] = token.slice(igual + 1);
    } else {
      const siguiente = argv[i + 1];
      if (siguiente !== undefined && !siguiente.startsWith("--")) {
        valores[nombre] = siguiente;
        i++;
      } else {
        valores[nombre] = true;
      }
    }
  }

  const [primero, segundo, ...resto] = positional;
  const grupo = primero ? grupos.find((g) => g.nombre === primero) : undefined;

  if (primero === undefined) return { tipo: "ayuda", grupo: null, accion: null, explicita: ayuda };
  if (!grupo) {
    if (ayuda) return { tipo: "ayuda", grupo: null, accion: null, explicita: true };
    return { tipo: "error", mensaje: `Grupo desconocido: ${primero}. Usa pnpm agentes --ayuda.` };
  }

  let accionNombre: string | undefined;
  let restoPosicionales: string[];
  if (grupo.accionImplicita) {
    accionNombre = grupo.acciones[0]?.nombre;
    restoPosicionales = [segundo, ...resto].filter((x): x is string => x !== undefined);
  } else {
    if (ayuda && segundo === undefined) return { tipo: "ayuda", grupo: grupo.nombre, accion: null, explicita: true };
    accionNombre = segundo;
    restoPosicionales = resto;
  }
  if (accionNombre === undefined) return { tipo: "ayuda", grupo: grupo.nombre, accion: null, explicita: ayuda };

  const accion = grupo.acciones.find((a) => a.nombre === accionNombre);
  if (!accion) {
    if (ayuda) return { tipo: "ayuda", grupo: grupo.nombre, accion: null, explicita: true };
    return { tipo: "error", mensaje: `Acción desconocida en ${grupo.nombre}: ${accionNombre}. Usa pnpm agentes ${grupo.nombre} --ayuda.` };
  }
  if (ayuda) return { tipo: "ayuda", grupo: grupo.nombre, accion: accion.nombre, explicita: true };

  const permitidas = new Map([...OPCIONES_GLOBALES, ...accion.opciones].map((o) => [o.nombre, o]));
  for (const [nombre, valor] of Object.entries(valores)) {
    if (nombre === "json") continue;
    const def = permitidas.get(nombre);
    if (!def) return { tipo: "error", mensaje: `Opción no reconocida: --${nombre}` };
    if (def.tipo === "valor" && valor === true) return { tipo: "error", mensaje: `Falta el valor de --${nombre}` };
    if (def.tipo === "bandera" && valor !== true) return { tipo: "error", mensaje: `La opción --${nombre} no lleva valor` };
    if (def.tipo === "valor" && typeof valor === "string" && valor.trim() === "") {
      return { tipo: "error", mensaje: `El valor de --${nombre} no puede estar vacío` };
    }
  }

  if (restoPosicionales.length !== accion.posicionales.length) {
    const esperados = accion.posicionales.length === 0 ? "ningún argumento" : accion.posicionales.map((p) => `<${p}>`).join(" ");
    const etiqueta = grupo.accionImplicita ? grupo.nombre : `${grupo.nombre} ${accion.nombre}`;
    return {
      tipo: "error",
      mensaje: `${etiqueta} espera ${esperados} y recibió ${restoPosicionales.length}. Usa pnpm agentes ${etiqueta} --ayuda.`,
    };
  }

  const opciones: Record<string, string | true> = {};
  for (const [nombre, valor] of Object.entries(valores)) {
    if (nombre !== "json") opciones[nombre] = valor;
  }
  return {
    tipo: "comando",
    grupo: grupo.nombre,
    accion: accion.nombre,
    posicionales: restoPosicionales,
    opciones,
    json: valores.json === true,
  };
}

/* ------------------------------------------------------------------ */
/*  Errores y códigos de salida                                        */
/* ------------------------------------------------------------------ */

/** Códigos de AgentesAdminError que significan "no existe" cuando no hay lista de problemas. */
const CODIGOS_NO_ENCONTRADO = new Set([
  "AGENTE_NO_ENCONTRADO",
  "FLUJO_NO_ENCONTRADO",
  "FUENTE_NO_ENCONTRADA",
  "HERRAMIENTA_INEXISTENTE",
]);

export interface ErrorTraducido {
  salida: ExitCode;
  codigo: string;
  mensaje: string;
  problemas: ProblemaResumen[];
}

/**
 * Traduce cualquier error a código de salida y texto. Reglas:
 *  - CliError: su propio código.
 *  - AgentesAdminError con lista de problemas (validación del documento o de la publicación): 3.
 *  - AgentesAdminError de "no existe" sin lista: 5. FUENTE_DESCUBRIMIENTO_FALLIDO: 4.
 *  - Otro AgentesAdminError: 3.
 *  - Cualquier otro error (base de datos, red): 4. El mensaje se depura con `ocultar`.
 */
export function traducirError(error: unknown, ocultar: readonly string[] = []): ErrorTraducido {
  if (error instanceof CliError) {
    return { salida: error.salida, codigo: error.codigo, mensaje: error.message, problemas: error.problemas };
  }
  if (error instanceof AgentesAdminError) {
    const detalles = Array.isArray(error.detalles) ? (error.detalles as ProblemaResumen[]) : [];
    const problemas = detalles.map((p) => ({ codigo: p.codigo, mensaje: ocultarValores(p.mensaje, ocultar) }));
    let salida: ExitCode = EXIT.VALIDACION;
    if (error.codigo === "FUENTE_DESCUBRIMIENTO_FALLIDO" || error.codigo === "FUENTE_BD_NO_VERIFICADA" || error.codigo === "APLICACION_FALLIDA") {
      salida = EXIT.INFRAESTRUCTURA;
    } else if (CODIGOS_NO_ENCONTRADO.has(error.codigo) && detalles.length === 0) salida = EXIT.NO_ENCONTRADO;
    return { salida, codigo: error.codigo, mensaje: error.message, problemas };
  }
  const bruto = error instanceof Error ? error.message : "error desconocido";
  return {
    salida: EXIT.INFRAESTRUCTURA,
    codigo: "INFRAESTRUCTURA",
    mensaje: `Error de infraestructura: ${ocultarValores(bruto, ocultar)}`,
    problemas: [],
  };
}

/** Sustituye valores sensibles (URL de base de datos, clave maestra) por un marcador. Ignora vacíos. */
export function ocultarValores(texto: string, valores: readonly string[]): string {
  let salida = texto;
  for (const valor of valores) {
    if (valor.length >= 4) salida = salida.split(valor).join("[oculto]");
  }
  return salida;
}

/* ------------------------------------------------------------------ */
/*  Formato de salida                                                  */
/* ------------------------------------------------------------------ */

export interface Escritor {
  out(linea: string): void;
  err(linea: string): void;
}

/** Escribe un resultado. En JSON, un objeto por línea (con ok: true). En texto, las líneas tal cual. */
export function escribirResultado(resultado: Resultado, json: boolean, escritor: Escritor): void {
  if (json) {
    for (const objeto of resultado.objetos) escritor.out(JSON.stringify({ ok: true, ...objeto }));
    return;
  }
  for (const linea of resultado.lineas) escritor.out(linea);
}

/** Escribe un error. En JSON va a la salida estándar como un objeto con ok: false. */
export function escribirError(error: ErrorTraducido, json: boolean, escritor: Escritor, grupo?: string, accion?: string): void {
  if (json) {
    escritor.out(
      JSON.stringify({
        ok: false,
        ...(grupo ? { grupo } : {}),
        ...(accion ? { accion } : {}),
        codigo: error.codigo,
        mensaje: error.mensaje,
        problemas: error.problemas,
        salida: error.salida,
      }),
    );
    return;
  }
  escritor.err(`Error ${error.codigo}: ${error.mensaje}`);
  for (const problema of error.problemas) escritor.err(`  - ${problema.codigo}: ${problema.mensaje}`);
}
