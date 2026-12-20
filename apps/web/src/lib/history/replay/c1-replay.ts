/**
 * Replay C1 del historial (D108): reproduce la ingesta de un prefijo de la captura cruda de la primera conexión sobre
 * una base PGlite nueva, con ids y reloj inyectados, y calcula un hash por tabla.
 *
 * No reimplementa la ingesta: cada mensaje de `messages.upsert` y `messaging-history.set` pasa por el mapeo real del
 * gateway (`mapWAMessage`, origen "history") y por los puertos reales de historial (`createHistoryPorts`), que llaman a
 * `ingestHistoryEvent` y `cerrarLoteHistorial`. Como lote se toma cada registro de la captura, igual que un POST del
 * gateway. Dos pasadas con la misma entrada deben dar el mismo hash en cada tabla.
 *
 * Modo apagón simulado (U4, D115): con `apagon` (CLI `--apagon <T1> <T2>`), la pasada se reordena con `aplicarApagon`
 * antes de ingerir. Se quitan los registros de mensajes en vivo (`messages.upsert`) y de historial no ON_DEMAND con
 * ts en [T1, T2); en T2 se reinyectan, en su orden original, los bloques ON_DEMAND (syncType 6) que contienen algún
 * mensaje de la ventana. La cobertura dice cuántos mensajes de la ventana recupera esa reinyección. La ingesta sigue
 * siendo la misma: solo cambia la secuencia de registros.
 *
 * Uso (CLI): `tsx c1-replay.ts <prefijo.jsonl> <pasada-1> <pasada-2> [--apagon <T1> <T2>]`. Las carpetas de pasada deben
 * estar bajo ~/.cache/mcg-work/c1 o ~/.cache/mcg-work/u4 y se vacían antes de cada pasada. Sin `--apagon`, ambas pasadas
 * son completas. Con `--apagon`, T1 y T2 son ISO 8601 (ventana [T1, T2)) y la pasada-2 simula el apagón; la pasada-1 sigue
 * completa. Imprime la cobertura y R1/R2 (medirInvariantesHistorial) de cada pasada. Código de salida 1 si los hashes
 * difieren.
 */
import { createHash } from "node:crypto";
import { readFile, rm, mkdir, stat } from "node:fs/promises";
import { Buffer } from "node:buffer";
import { homedir } from "node:os";
import * as path from "node:path";
import {
  createLiveContainer,
  medirInvariantesHistorial,
  openDatabase,
  organizations,
  channels,
  type DbClient,
  type InvariantesHistorial,
} from "@agency/db";
import type { IdGenerator } from "@agency/core";
import type { MediaStorageAdapter } from "@agency/media-storage";
import { mapWAMessage } from "../../../../../gateway-baileys/src/history/mapper";
import { decodeRecordLine, type CaptureRecord } from "../../../../../gateway-baileys/src/raw-capture";
import { setLogSink } from "../../log/logger";
import { createHistoryPorts } from "../wiring";
import type { HistoryPorts } from "../ports";

/** Eventos de la captura que alimentan la ingesta de historial. */
const EVENTOS_DE_HISTORIAL = new Set(["messages.upsert", "messaging-history.set"]);

/** Reloj fijo del replay: la hora de recepción y los `*_at` de sistema no dependen de la ejecución. */
export const RELOJ_REPLAY = new Date("2026-12-19T12:00:00.000Z");

/** Organización y canal del replay. Ids fijos fuera del contador para no colisionar con los generados. */
const ORGANIZACION_REPLAY = uuidDe(1);
const CANAL_REPLAY = uuidDe(2);
const PRIMER_ID_GENERADO = 100;

/** Columnas de sistema con marca de tiempo que NO se comparan (escritas con el reloj del repositorio). */
const CONTENIDO_AT = new Set(["occurred_at", "edited_at", "deleted_at", "sent_at", "last_message_at", "last_inbound_at"]);

export interface TablaHash {
  tabla: string;
  filas: number;
  sha256: string;
}

/** Ventana de apagón simulado: [desde, hasta) en ISO 8601, comparada con el `ts` de cada registro. */
export interface VentanaApagon {
  desde: string;
  hasta: string;
}

export interface CoberturaApagon {
  ventana: VentanaApagon;
  /** Registros de messages.upsert y messaging-history.set no ON_DEMAND que se han quitado de la pasada. */
  registrosRecortados: number;
  /** Claves distintas (remoteJid|id) de los mensajes que se ingieren en los registros recortados. */
  mensajesVentana: number;
  /** De esas claves, las que aparecen en algún bloque ON_DEMAND reinyectado. */
  mensajesCubiertos: number;
  /** Bloques ON_DEMAND reinyectados en T2. */
  bloquesReinyectados: number;
}

export interface ResultadoReplay {
  registros: number;
  mensajesMapeados: number;
  omitidos: Record<string, number>;
  ingeridos: number;
  duplicados: number;
  estados: number;
  fallos: Record<string, number>;
  /** Solo con apagón simulado. */
  apagon?: CoberturaApagon;
  /** Solo con `medirInvariantes`: medidas dentro de la transacción de la base, antes de cerrarla. */
  invariantes?: InvariantesHistorial;
  tablas: TablaHash[];
  sha256: string;
}

export interface OpcionesReplay {
  /** Carpeta de la base PGlite. Sin valor, base en memoria (pruebas). */
  dataDir?: string;
  /** Si se da, la pasada simula un apagón en esa ventana (ver aplicarApagon). */
  apagon?: VentanaApagon;
  /** Si es true, mide R1 y R2 sobre la base antes de cerrarla. */
  medirInvariantes?: boolean;
}

/** UUID determinista de n (formato v4 válido, para columnas uuid). */
export function uuidDe(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

/** Columna de sistema: marca de tiempo que escribe el reloj del repositorio, no el evento. */
export function esColumnaDeSistema(nombre: string): boolean {
  return nombre.endsWith("_at") && !CONTENIDO_AT.has(nombre);
}

/** Lee el prefijo de la captura y reproduce la ingesta. */
export async function replayPrefijo(rutaCaptura: string, opciones: OpcionesReplay = {}): Promise<ResultadoReplay> {
  const texto = await readFile(rutaCaptura, "utf8");
  return replayLineas(texto.split("\n").filter((linea) => linea.trim().length > 0), opciones);
}

/** Reproduce una lista de registros JSON Lines de la captura cruda. */
export async function replayLineas(lineas: readonly string[], opciones: OpcionesReplay = {}): Promise<ResultadoReplay> {
  setLogSink(() => undefined);
  const aplicado = opciones.apagon ? aplicarApagon(lineas, opciones.apagon) : undefined;
  const entrada = aplicado?.lineas ?? lineas;
  const client: DbClient = await openDatabase(opciones.dataDir);
  try {
    const contador = contadorDeIds(PRIMER_ID_GENERADO);
    const container = await createLiveContainer({
      pglite: client,
      masterKey: Buffer.alloc(32, 1),
      realMode: true,
      clock: { now: () => new Date(RELOJ_REPLAY.getTime()) },
      ids: contador,
    });
    await container.client.db.insert(organizations).values({ id: ORGANIZACION_REPLAY, name: "Replay C1", timezone: "Europe/Madrid" });
    await container.client.db.insert(channels).values({
      id: CANAL_REPLAY,
      organizationId: ORGANIZACION_REPLAY,
      provider: "baileys-gateway",
      displayName: "Canal de replay C1",
      externalAccountId: uuidDe(3),
      status: "active",
      capabilities: {},
    });
    const ports = createHistoryPorts({ container, storage: {} as MediaStorageAdapter });
    const resultado = await ingerir(entrada, ports);
    // Antes de cerrar: replayLineas cierra la base en finally, así que las invariantes se miden aquí dentro.
    const invariantes = opciones.medirInvariantes ? await medirInvariantesHistorial(container.client.db) : undefined;
    const tablas = await hashPorTabla(container.client.db);
    return {
      ...resultado,
      ...(aplicado ? { apagon: aplicado.cobertura } : {}),
      ...(invariantes ? { invariantes } : {}),
      tablas,
      sha256: hashTotal(tablas),
    };
  } finally {
    await client.close();
  }
}

/** Contexto del mapeo de historial. Lo comparten la ingesta y el cálculo de cobertura del apagón. */
function contextoDeHistorial() {
  return {
    organizationId: ORGANIZACION_REPLAY,
    channelId: CANAL_REPLAY,
    origin: "history" as const,
    recepcionMs: RELOJ_REPLAY.getTime(),
    // Nombre de chat fijo: el del servicio depende del reloj y de la agenda, que el replay no reproduce.
    chatName: () => null,
  };
}

const TIPO_ON_DEMAND = 6;

function esOnDemand(registro: CaptureRecord): boolean {
  return registro.event === "messaging-history.set" && (registro.payload as { syncType?: unknown } | null)?.syncType === TIPO_ON_DEMAND;
}

function mensajesDeRegistro(registro: CaptureRecord): MensajeWA[] {
  const cuerpo = registro.payload as { messages?: unknown[] } | null;
  return Array.isArray(cuerpo?.messages) ? (cuerpo!.messages as MensajeWA[]) : [];
}

function claveDeMensaje(mensaje: MensajeWA): string {
  return `${mensaje.key.remoteJid}|${mensaje.key.id}`;
}

/**
 * Simula un apagón del gateway sobre una lista de registros (sin ingerir nada; solo reordena las líneas):
 * (a) quita los registros messages.upsert y messaging-history.set no ON_DEMAND con ts en [desde, hasta);
 * (b) en el primer registro con ts >= hasta reinyecta, en su orden original, los bloques ON_DEMAND que contienen algún
 *     mensaje ingerible de la ventana (los que quedan en su posición original también se conservan: un bloque
 *     reinyectado puede ingerirse dos veces, y la deduplicación de la ingesta lo absorbe);
 * (c) el resto de registros sigue igual.
 * La cobertura cuenta las claves (remoteJid|id) de la ventana que aparecen en los bloques reinyectados.
 */
export function aplicarApagon(
  lineas: readonly string[],
  ventana: VentanaApagon,
): { lineas: string[]; cobertura: CoberturaApagon } {
  const desde = Date.parse(ventana.desde);
  const hasta = Date.parse(ventana.hasta);
  if (!(desde < hasta)) throw new Error("ventana de apagón inválida: desde debe ser anterior a hasta");
  const registros = lineas.map((linea) => ({ linea, registro: decodeRecordLine(linea) }));
  const recortado = (registro: CaptureRecord): boolean => {
    const t = Date.parse(registro.ts);
    return t >= desde && t < hasta && EVENTOS_DE_HISTORIAL.has(registro.event) && !esOnDemand(registro);
  };

  const ctx = contextoDeHistorial();
  const claves = new Set<string>();
  let registrosRecortados = 0;
  for (const { registro } of registros) {
    if (!recortado(registro)) continue;
    registrosRecortados += 1;
    for (const mensaje of mensajesDeRegistro(registro)) {
      if (mapWAMessage(mensaje, ctx).status === "skipped") continue;
      claves.add(claveDeMensaje(mensaje));
    }
  }

  const bloques: string[] = [];
  const clavesReinyectadas = new Set<string>();
  for (const { linea, registro } of registros) {
    if (!esOnDemand(registro)) continue;
    const clavesBloque = mensajesDeRegistro(registro).map(claveDeMensaje);
    if (!clavesBloque.some((clave) => claves.has(clave))) continue;
    bloques.push(linea);
    for (const clave of clavesBloque) clavesReinyectadas.add(clave);
  }

  const salida: string[] = [];
  let reinyectado = false;
  for (const { linea, registro } of registros) {
    if (!reinyectado && Date.parse(registro.ts) >= hasta) {
      salida.push(...bloques);
      reinyectado = true;
    }
    if (!recortado(registro)) salida.push(linea);
  }
  if (!reinyectado) salida.push(...bloques);

  let mensajesCubiertos = 0;
  for (const clave of claves) if (clavesReinyectadas.has(clave)) mensajesCubiertos += 1;
  return {
    lineas: salida,
    cobertura: {
      ventana: { desde: ventana.desde, hasta: ventana.hasta },
      registrosRecortados,
      mensajesVentana: claves.size,
      mensajesCubiertos,
      bloquesReinyectados: bloques.length,
    },
  };
}

/** Contador determinista de ids: la misma secuencia de llamadas da los mismos ids. */
function contadorDeIds(desde: number): IdGenerator {
  let n = desde;
  return { next: () => uuidDe((n += 1)) };
}

type MensajeWA = Parameters<typeof mapWAMessage>[0];

async function ingerir(lineas: readonly string[], ports: HistoryPorts): Promise<Omit<ResultadoReplay, "tablas" | "sha256">> {
  const resultado = {
    registros: 0,
    mensajesMapeados: 0,
    omitidos: {} as Record<string, number>,
    ingeridos: 0,
    duplicados: 0,
    estados: 0,
    fallos: {} as Record<string, number>,
  };
  const ctx = contextoDeHistorial();
  for (const [indice, linea] of lineas.entries()) {
    const registro = decodeRecordLine(linea);
    if (!EVENTOS_DE_HISTORIAL.has(registro.event)) continue;
    resultado.registros += 1;
    const mensajes = mensajesDeRegistro(registro);
    // Traza opcional (C1_TRAZA=1) a la salida de error: solo contadores, sin contenido de mensajes.
    if (process.env.C1_TRAZA === "1") {
      process.stderr.write(`registro linea=${indice} evento=${registro.event} mensajes=${mensajes.length} ingeridos=${resultado.ingeridos}\n`);
    }
    const conversaciones = new Set<string>();
    for (const mensaje of mensajes) {
      const mapeado = mapWAMessage(mensaje, ctx);
      if (mapeado.status === "skipped") {
        resultado.omitidos[mapeado.reason] = (resultado.omitidos[mapeado.reason] ?? 0) + 1;
        continue;
      }
      resultado.mensajesMapeados += 1;
      const ingesta = await ports.ingestHistoryEvent({
        organizationId: ORGANIZACION_REPLAY,
        channelId: CANAL_REPLAY,
        event: mapeado.event,
      });
      if (!ingesta.ok) {
        resultado.fallos[ingesta.code] = (resultado.fallos[ingesta.code] ?? 0) + 1;
        continue;
      }
      if (ingesta.skipped === "estado") resultado.estados += 1;
      else if (ingesta.duplicate) resultado.duplicados += 1;
      else resultado.ingeridos += 1;
      if (ingesta.conversationId) conversaciones.add(ingesta.conversationId);
    }
    // Cierre del lote: un lote por registro, como un POST del gateway (la ruta cierra tras ingerir).
    if (conversaciones.size > 0) {
      await ports.cerrarLoteHistorial({ organizationId: ORGANIZACION_REPLAY, conversationIds: [...conversaciones] });
    }
  }
  return resultado;
}

function filas(res: unknown): Array<Record<string, unknown>> {
  return (Array.isArray(res) ? res : (res as { rows: Array<Record<string, unknown>> }).rows) as Array<Record<string, unknown>>;
}

function comillas(identificador: string): string {
  return `"${identificador.replace(/"/g, '""')}"`;
}

/**
 * Hash por tabla: SELECT de las columnas no de sistema, ordenado por clave primaria (o por todas las columnas si no la
 * hay), con cada valor como texto. Una fila es una línea; la tabla, el sha256 de sus líneas.
 */
export async function hashPorTabla(db: DbClient["db"]): Promise<TablaHash[]> {
  const run = (sql: string) => db.execute(sql);
  const tablas = filas(
    await run(
      "select table_name as nombre from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name",
    ),
  ).map((r) => String(r.nombre));
  const salida: TablaHash[] = [];
  for (const tabla of tablas) {
    const columnas = filas(
      await run(
        `select column_name as nombre from information_schema.columns where table_schema = 'public' and table_name = '${tabla}' order by ordinal_position`,
      ),
    )
      .map((r) => String(r.nombre))
      .filter((c) => !esColumnaDeSistema(c));
    const clave = filas(
      await run(
        `select kcu.column_name as nombre from information_schema.table_constraints tc join information_schema.key_column_usage kcu on kcu.constraint_name = tc.constraint_name and kcu.table_schema = tc.table_schema where tc.constraint_type = 'PRIMARY KEY' and tc.table_schema = 'public' and tc.table_name = '${tabla}' order by kcu.ordinal_position`,
      ),
    )
      .map((r) => String(r.nombre))
      .filter((c) => columnas.includes(c));
    const hash = createHash("sha256");
    if (columnas.length === 0) {
      const [conteo] = filas(await run(`select count(*)::text as n from ${comillas(tabla)}`));
      hash.update(`${String(conteo?.n ?? 0)}\n`);
      salida.push({ tabla, filas: Number(conteo?.n ?? 0), sha256: hash.digest("hex") });
      continue;
    }
    const seleccion = columnas.map((c) => `${comillas(c)}::text as ${comillas(c)}`).join(", ");
    const orden = (clave.length > 0 ? clave : columnas).map((c) => `${comillas(c)}::text`).join(", ");
    const filasTabla = filas(await run(`select ${seleccion} from ${comillas(tabla)} order by ${orden}`));
    for (const fila of filasTabla) hash.update(`${JSON.stringify(columnas.map((c) => fila[c] ?? null))}\n`);
    salida.push({ tabla, filas: filasTabla.length, sha256: hash.digest("hex") });
  }
  return salida;
}

function hashTotal(tablas: readonly TablaHash[]): string {
  const hash = createHash("sha256");
  for (const t of tablas) hash.update(`${t.tabla}:${t.filas}:${t.sha256}\n`);
  return hash.digest("hex");
}

/** Compara dos pasadas tabla a tabla. Devuelve las tablas que difieren (vacío si son iguales). */
export function tablasQueDifieren(a: readonly TablaHash[], b: readonly TablaHash[]): string[] {
  const porNombre = new Map(b.map((t) => [t.tabla, t]));
  const difieren: string[] = [];
  for (const t of a) {
    const otra = porNombre.get(t.tabla);
    if (!otra || otra.sha256 !== t.sha256 || otra.filas !== t.filas) difieren.push(t.tabla);
  }
  for (const t of b) if (!a.some((x) => x.tabla === t.tabla)) difieren.push(t.tabla);
  return difieren;
}

/* ------------------------------------------------------------------ CLI */

/** Raíces permitidas para las carpetas de pasada: la del replay C1 y la de la unidad U4. Nada fuera de ellas. */
const RAICES_PASADAS = [path.join(homedir(), ".cache", "mcg-work", "c1"), path.join(homedir(), ".cache", "mcg-work", "u4")];

async function preparaPasada(dir: string): Promise<string> {
  const absoluta = path.resolve(dir);
  if (!RAICES_PASADAS.some((raiz) => absoluta.startsWith(`${raiz}${path.sep}`))) {
    throw new Error(`la pasada debe estar bajo ${RAICES_PASADAS.join(" o ")}`);
  }
  await rm(absoluta, { recursive: true, force: true });
  await mkdir(absoluta, { recursive: true, mode: 0o700 });
  return absoluta;
}

const USO = "uso: c1-replay.ts <prefijo.jsonl> <pasada-1> <pasada-2> [--apagon <T1> <T2>]\n";

/** Lee `--apagon <T1> <T2>` y devuelve la ventana y los argumentos posicionales. Null si la ventana es inválida. */
function leeArgumentos(args: string[]): { posicionales: string[]; apagon?: VentanaApagon } | null {
  const indice = args.indexOf("--apagon");
  if (indice < 0) return { posicionales: args };
  const desde = args[indice + 1];
  const hasta = args[indice + 2];
  if (!desde || !hasta) return null;
  if (!(Date.parse(desde) < Date.parse(hasta))) return null;
  return { posicionales: [...args.slice(0, indice), ...args.slice(indice + 3)], apagon: { desde, hasta } };
}

function lineaInvariantes(i: InvariantesHistorial): string {
  return (
    `R1 duplicadosProviderMessageId=${i.duplicadosProviderMessageId} ` +
    `R2 chatsSinUltimoMensajeNulo=${i.chatsSinUltimoMensajeNulo} chatsUltimoMensajeDistinto=${i.chatsUltimoMensajeDistinto} ` +
    `inversiones=${i.inversiones} mensajesFueraDePosicion=${i.mensajesFueraDePosicion} chatsSecuenciaRota=${i.chatsSecuenciaRota} ` +
    `(chats=${i.chats} conMensajes=${i.chatsConMensajes} mensajes=${i.mensajes})`
  );
}

async function principal(args: string[]): Promise<number> {
  const leidos = leeArgumentos(args);
  const [captura, dir1, dir2] = leidos?.posicionales ?? [];
  if (!leidos || !captura || !dir1 || !dir2) {
    process.stderr.write(USO);
    return 2;
  }
  const { apagon } = leidos;
  await stat(captura);
  const pasada1 = await replayPrefijo(captura, { dataDir: await preparaPasada(dir1), medirInvariantes: true });
  const pasada2 = await replayPrefijo(captura, {
    dataDir: await preparaPasada(dir2),
    medirInvariantes: true,
    ...(apagon ? { apagon } : {}),
  });
  const difieren = tablasQueDifieren(pasada1.tablas, pasada2.tablas);
  const linea = (r: ResultadoReplay) =>
    `registros=${r.registros} mapeados=${r.mensajesMapeados} ingeridos=${r.ingeridos} duplicados=${r.duplicados} estados=${r.estados} ` +
    `omitidos=${JSON.stringify(r.omitidos)} fallos=${JSON.stringify(r.fallos)}`;
  process.stdout.write(`pasada-1: ${linea(pasada1)}\npasada-2: ${linea(pasada2)}\n`);
  if (pasada1.invariantes) process.stdout.write(`pasada-1 ${lineaInvariantes(pasada1.invariantes)}\n`);
  if (pasada2.apagon) {
    const c = pasada2.apagon;
    process.stdout.write(
      `apagon: ventana=[${c.ventana.desde}, ${c.ventana.hasta}) registrosRecortados=${c.registrosRecortados} ` +
        `cobertura=${c.mensajesCubiertos} de ${c.mensajesVentana} mensajes bloquesReinyectados=${c.bloquesReinyectados}\n`,
    );
  }
  if (pasada2.invariantes) process.stdout.write(`pasada-2 ${lineaInvariantes(pasada2.invariantes)}\n`);
  for (const t of pasada1.tablas) {
    process.stdout.write(`${t.tabla} filas=${t.filas} p1=${t.sha256.slice(0, 16)} p2=${(pasada2.tablas.find((x) => x.tabla === t.tabla)?.sha256 ?? "-").slice(0, 16)}\n`);
  }
  process.stdout.write(`sha256 total p1=${pasada1.sha256} p2=${pasada2.sha256}\n`);
  if (difieren.length === 0 && pasada1.sha256 === pasada2.sha256) {
    process.stdout.write("veredicto: IGUALES\n");
    return 0;
  }
  process.stdout.write(`veredicto: DISTINTAS en ${difieren.join(", ") || "(total)"}\n`);
  return 1;
}

// Ejecución directa (tsx); importado desde las pruebas no arranca la CLI.
if (typeof require !== "undefined" && typeof module !== "undefined" && require.main === module) {
  principal(process.argv.slice(2)).then(
    (codigo) => process.exit(codigo),
    (error: unknown) => {
      process.stderr.write(`error: ${error instanceof Error ? error.name : "desconocido"}\n`);
      process.exit(1);
    },
  );
}
