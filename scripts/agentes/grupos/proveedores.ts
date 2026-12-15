/*
 * Grupo `proveedores`: lista, añade, edita y quita conexiones de IA, prueba su clave y lista sus
 * modelos. Las conexiones viven en los ajustes de la app (ai_connections) y su clave en secretos.
 * Ninguna acción recibe ni imprime claves: `agregar` exige que el secreto ya exista (pnpm secrets:set),
 * `quitar` nunca borra el secreto y `probar` lo lee solo dentro del servicio de ajustes.
 */
import {
  AI_PRESET_IDS,
  aiConnectionSecretName,
  type AiConnection,
  type AiPresetId,
} from "../../../apps/web/src/app/ajustes/ia/profiles";
import { resolveBaseUrl } from "../../../apps/web/src/app/ajustes/ia/service";
import { AI_KEY_SECRET_NAMES, SECRET_NAMES } from "../../../apps/web/src/lib/secrets/catalog";
import { filterModels, formatContext, formatUsdPerMillion } from "../../../apps/web/src/app/ajustes/ia/models-filter";
import { CliError, EXIT, type Resultado } from "../cli";
import type { Dependencias, RegistroResultado } from "../contexto";
import { ok, opcionTexto, requerirOpcion, type EntradaAccion } from "./comun";

/** Identificador simple: minúsculas, dígitos, guion y guion bajo. Sin puntos: el id forma parte del nombre del secreto. */
const PATRON_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;
/** Nombre de secreto de una conexión: `ai.<algo>.api_key`. */
const PATRON_SECRETO = /^ai\.[a-z0-9_-]+\.api_key$/;
const NOMBRE_MAX = 60;

export async function ejecutarProveedores(accion: string, entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  switch (accion) {
    case "listar":
      return listar(deps);
    case "probar":
      return probar(entrada, deps);
    case "modelos":
      return modelos(entrada, deps);
    case "agregar":
      return agregar(entrada, deps);
    case "editar":
      return editar(entrada, deps);
    case "quitar":
      return quitar(entrada, deps);
    default:
      throw new CliError("USO", `Acción desconocida: ${accion}`, EXIT.USO);
  }
}

async function listar(deps: Dependencias): Promise<Resultado> {
  const [conexiones, ajustes] = await Promise.all([deps.proveedores.conexiones(), deps.proveedores.ajustes()]);
  const objetos = conexiones.map((c) => ({
    tipo: "proveedor",
    id: c.id,
    nombre: c.name,
    preset: c.preset,
    baseUrl: c.baseUrl,
    secreto: c.secretName,
    activa: c.id === ajustes.connectionId,
  }));
  const lineas =
    conexiones.length === 0
      ? ["No hay conexiones de proveedor guardadas."]
      : conexiones.map((c) => {
          const marca = c.id === ajustes.connectionId ? "*" : " ";
          return `${marca} ${c.id}  ${c.name}  (${c.preset})  ${c.baseUrl}  secreto: ${c.secretName}`;
        });
  if (objetos.some((o) => o.activa)) lineas.push("", "* conexión activa para el motor de IA.");
  return ok(lineas, objetos);
}

async function exigirConexion(deps: Dependencias, id: string): Promise<AiConnection> {
  const conexiones = await deps.proveedores.conexiones();
  const encontrada = conexiones.find((c) => c.id === id);
  if (!encontrada) {
    throw new CliError("CONEXION_NO_ENCONTRADA", `No existe una conexión de proveedor con id ${id}`, EXIT.NO_ENCONTRADO);
  }
  return encontrada;
}

async function probar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  await exigirConexion(deps, id);
  const modelo = opcionTexto(entrada.opciones, "modelo");
  const resultado = await deps.proveedores.probar(id, modelo);
  if (!resultado.ok) throw new CliError("PROVEEDOR_NO_RESPONDE", resultado.error, EXIT.INFRAESTRUCTURA);
  return ok([resultado.detail], [{ tipo: "prueba", conexion: id, resultado: "ok", detalle: resultado.detail }]);
}

async function agregar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const { opciones } = entrada;
  const id = requerirOpcion(opciones, "id");
  const presetTexto = requerirOpcion(opciones, "preset");
  const nombre = requerirOpcion(opciones, "nombre").trim();
  const baseUrlOpcion = opcionTexto(opciones, "base-url");

  if (!PATRON_ID.test(id)) {
    throw new CliError(
      "ID_NO_VALIDO",
      "El id debe empezar por letra o número y usar solo minúsculas, números, guiones y guiones bajos (máximo 40 caracteres).",
      EXIT.VALIDACION,
    );
  }
  if (!esPreset(presetTexto)) {
    throw new CliError("PRESET_NO_VALIDO", `Preset desconocido. Usa uno de: ${AI_PRESET_IDS.join(", ")}.`, EXIT.VALIDACION);
  }
  if (nombre === "" || nombre.length > NOMBRE_MAX) {
    throw new CliError("NOMBRE_NO_VALIDO", `El nombre debe tener entre 1 y ${NOMBRE_MAX} caracteres.`, EXIT.VALIDACION);
  }
  if (presetTexto === "personalizado" && baseUrlOpcion === undefined) {
    throw new CliError("USO", "Falta --base-url: el preset personalizado necesita la URL base del proveedor.", EXIT.USO);
  }
  if (presetTexto !== "personalizado" && baseUrlOpcion !== undefined) {
    throw new CliError("BASE_URL_NO_VALIDA", "Los presets fijan su URL base. --base-url solo aplica al preset personalizado.", EXIT.VALIDACION);
  }
  const baseUrl = resolveBaseUrl(presetTexto, baseUrlOpcion);
  if (!baseUrl.ok) throw new CliError("BASE_URL_NO_VALIDA", baseUrl.message, EXIT.VALIDACION);

  const secreto = opcionTexto(opciones, "secreto") ?? aiConnectionSecretName(id);
  if (!PATRON_SECRETO.test(secreto)) {
    throw new CliError("SECRETO_NO_VALIDO", "El secreto debe llamarse ai.<nombre>.api_key (por defecto, ai.<id>.api_key).", EXIT.VALIDACION);
  }
  if (!(await deps.proveedores.secretoExiste(secreto))) {
    // Solo se sugiere `secrets:set` para nombres del catálogo: los demás no se pueden guardar desde el terminal.
    const enCatalogo = (SECRET_NAMES as readonly string[]).includes(secreto);
    throw new CliError(
      "SECRETO_NO_EXISTE",
      enCatalogo
        ? `No existe el secreto ${secreto}. Guarda la clave antes con: pnpm secrets:set ${secreto}`
        : `No existe el secreto ${secreto}, y ese nombre no está en el catálogo de secretos. Usa --secreto con uno de: ${AI_KEY_SECRET_NAMES.join(", ")}.`,
      EXIT.VALIDACION,
    );
  }

  const resultado = await deps.proveedores.agregar({
    id,
    name: nombre,
    preset: presetTexto as AiPresetId,
    baseUrl: baseUrl.value,
    secretName: secreto,
    reemplazar: opciones.reemplazar === true,
  });
  return resultadoRegistro(resultado, "agregada", `Conexión ${id} agregada (${presetTexto}). Comprueba la clave con: pnpm agentes proveedores probar ${id}`);
}

async function editar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  const { opciones } = entrada;
  const nombre = opcionTexto(opciones, "nombre");
  const baseUrlOpcion = opcionTexto(opciones, "base-url");
  const activaTexto = opcionTexto(opciones, "activa");
  if (nombre === undefined && baseUrlOpcion === undefined && activaTexto === undefined) {
    throw new CliError("USO", "Indica al menos un cambio: --nombre, --base-url o --activa true|false.", EXIT.USO);
  }

  const actual = await exigirConexion(deps, id);
  if (nombre !== undefined && (nombre.trim() === "" || nombre.trim().length > NOMBRE_MAX)) {
    throw new CliError("NOMBRE_NO_VALIDO", `El nombre debe tener entre 1 y ${NOMBRE_MAX} caracteres.`, EXIT.VALIDACION);
  }
  if (activaTexto !== undefined && activaTexto !== "true" && activaTexto !== "false") {
    throw new CliError("ACTIVA_NO_VALIDA", "--activa acepta solo true o false.", EXIT.VALIDACION);
  }
  let baseUrl: string | undefined;
  if (baseUrlOpcion !== undefined) {
    if (actual.preset !== "personalizado") {
      throw new CliError("BASE_URL_NO_VALIDA", "Los presets fijan su URL base. --base-url solo aplica a conexiones personalizadas.", EXIT.VALIDACION);
    }
    const resuelta = resolveBaseUrl(actual.preset, baseUrlOpcion);
    if (!resuelta.ok) throw new CliError("BASE_URL_NO_VALIDA", resuelta.message, EXIT.VALIDACION);
    baseUrl = resuelta.value;
  }

  const resultado = await deps.proveedores.editar(id, {
    ...(nombre !== undefined ? { name: nombre.trim() } : {}),
    ...(baseUrl !== undefined ? { baseUrl } : {}),
    ...(activaTexto !== undefined ? { activa: activaTexto === "true" } : {}),
  });
  return resultadoRegistro(resultado, "editada", `Conexión ${id} actualizada.`);
}

async function quitar(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  if (entrada.opciones.confirmar !== true) {
    throw new CliError(
      "CONFIRMACION_REQUERIDA",
      `No se ha quitado la conexión ${id}: falta --confirmar. Quitarla la retira del motor de IA; el secreto no se borra. Repite el comando con --confirmar.`,
      EXIT.USO,
    );
  }
  const resultado = await deps.proveedores.quitar(id);
  return resultadoRegistro(resultado, "quitada", `Conexión ${id} quitada. Su secreto se conserva.`);
}

function esPreset(valor: string): valor is AiPresetId {
  return (AI_PRESET_IDS as readonly string[]).includes(valor);
}

/** Convierte el resultado del servicio en salida de la CLI. Los códigos de error se traducen a salida. */
function resultadoRegistro(resultado: RegistroResultado, accion: "agregada" | "editada" | "quitada", texto: string): Resultado {
  if (!resultado.ok) {
    if (resultado.codigo === "NO_ENCONTRADA") throw new CliError("CONEXION_NO_ENCONTRADA", resultado.error, EXIT.NO_ENCONTRADO);
    throw new CliError(resultado.codigo, resultado.error, EXIT.VALIDACION);
  }
  const c = resultado.connection;
  return ok([texto], [
    {
      tipo: "proveedor",
      accion,
      id: c.id,
      nombre: c.name,
      preset: c.preset,
      baseUrl: c.baseUrl,
      secreto: c.secretName,
      activa: resultado.activa,
    },
  ]);
}

async function modelos(entrada: EntradaAccion, deps: Dependencias): Promise<Resultado> {
  const id = entrada.posicionales[0] as string;
  await exigirConexion(deps, id);
  const lista = await deps.proveedores.modelos(id);
  if (!lista.ok) throw new CliError("PROVEEDOR_NO_RESPONDE", lista.error, EXIT.INFRAESTRUCTURA);

  const filtrados = filterModels(lista.modelos, {
    query: opcionTexto(entrada.opciones, "buscar") ?? "",
    onlyWithTools: entrada.opciones["con-herramientas"] === true,
  });
  const objetos = filtrados.map((m) => ({
    tipo: "modelo",
    conexion: id,
    id: m.id,
    nombre: m.name,
    contextoTokens: m.contextLength,
    precioEntradaUsdPorMTok: m.inputUsdPerMTok,
    precioSalidaUsdPorMTok: m.outputUsdPerMTok,
    herramientas: m.supportsTools,
  }));
  const lineas = filtrados.map(
    (m) =>
      `${m.id}  contexto: ${formatContext(m.contextLength)}  entrada: ${formatUsdPerMillion(m.inputUsdPerMTok)}  salida: ${formatUsdPerMillion(m.outputUsdPerMTok)}  herramientas: ${m.supportsTools ? "sí" : "no"}`,
  );
  if (filtrados.length === 0) lineas.push(`Ningún modelo de ${lista.nombre} coincide con el filtro.`);
  return ok(lineas, objetos);
}
