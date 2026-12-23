import * as fs from "node:fs";
import * as path from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { esNombreReal } from "@agency/core/src/identity";
import { RANGO_FUENTE } from "@agency/core/src/pipeline/nombres";
import type { ContadoresCola } from "@agency/core/src/pipeline/informe";
import { type ContactName, type ContactNameSource } from "./contact-names";
import { decidirRecalculoCompletitud, type DatosCompletitud } from "./completitud";
import { parseFase, type FaseMedio } from "./medios";

/**
 * Rango (DP2) de cada fuente de nombre de contacto. El notify del historial y el pushName cuentan como pushName (1):
 * `push_name` es el campo `notify` de Baileys (contact-names.ts).
 */
const RANGO_POR_FUENTE: Readonly<Record<ContactNameSource, number>> = {
  address_book: RANGO_FUENTE.agenda,
  push_name: RANGO_FUENTE.pushName,
};

/**
 * Cola persistente de la importación de historial (plan §3.1). Usa `node:sqlite` (sin dependencias
 * nativas). Cada elemento tiene una clave natural única: encolar dos veces lo mismo no hace nada,
 * aunque el primero ya esté `done`.
 *
 * Tiempos en epoch ms (enteros). Los estados de la cola son: pending | running | done | dead.
 */

export type QueueKind = "message" | "media" | "backfill_chat";
/** sin_hora: cuarentena de D71 (mensaje de historial sin hora válida). Nunca se reclama ni cuenta como pendiente. */
export type QueueStatus = "pending" | "running" | "done" | "dead" | "sin_hora";
export type ChatKind = "individual" | "group";
export type ChatState = "pending" | "importing" | "complete" | "partial" | "pendiente_de_red";

export interface QueueItem {
  id: number;
  kind: QueueKind;
  naturalKey: string;
  payload: string;
  status: QueueStatus;
  attempts: number;
  nextAttemptAt: number;
  lastError: string | null;
  createdAt: number;
  /** Fase de un medio (diseño §2.3). Null en mensajes y en medios que aún no han empezado. */
  fase: FaseMedio | null;
}

export interface ChatRow {
  jid: string;
  kind: ChatKind;
  displayName: string | null;
  /** Marca del nombre de chat (ms). Null en chats con nombre anterior a la unidad 2b. */
  displayNameMarca: number | null;
  /** JSON de la clave del mensaje más antiguo conocido (cursor de backfill). */
  oldestKey: string | null;
  /** Timestamp del mensaje más antiguo, en segundos (como lo entrega WhatsApp). */
  oldestTs: number | null;
  /** Timestamp del mensaje más reciente conocido, en segundos. Null en chats anteriores a la columna. */
  newestTs: number | null;
  /** Clave JSON del ancla superior del apagón: mensaje recibido más antiguo tras reconectar (recuperacion.ts). */
  anclaSuperiorKey: string | null;
  /** Marca en segundos de la ancla superior del apagón. */
  anclaSuperiorTs: number | null;
  /**
   * El backfill antiguo del chat llegó a complete (D116). Solo lo escribe el backfill (setChatState): la recuperación tras un
   * apagón no lo cambia, así que cerrar el tramo reciente no puede dar por completo un chat cuyo historial antiguo es parcial.
   */
  completoBackfill: boolean;
  /** Actividad del chat según WhatsApp (conversationTimestamp), en segundos (R5). Null si WhatsApp no la ha informado. */
  waConversationTs: number | null;
  /** Motivo por el que la regla de huecos no puede verificar el chat (R5). Null si verifica o no aplica. */
  huecosNoVerificables: string | null;
  state: ChatState;
  /** Motivo de un estado que no es pending ni importing (§2.1), y de complete (completo_segun_whatsapp). Null si no hay. */
  motivo: string | null;
  messagesImported: number;
}

/** Resumen de la cola por chat (ver messageIndex). `newestId` es el id de WhatsApp del mensaje hecho más reciente. */
/** Chat del grupo B con su ancla propia (mensaje saliente más antiguo, en segundos). Ver ownAnchorCandidates. */
export interface OwnAnchorCandidate {
  readonly jid: string;
  /** Clave JSON del cursor (fromMe verdadero), igual que la que guarda advanceCursor. */
  readonly keyJson: string;
  readonly ts: number;
}

export interface MessageIndexEntry {
  unsettled: number;
  expected: number;
  newestId: string | null;
  newestAt: string | null;
}

/** Forma del payload de backfill (service.ts la define igual; aquí solo para reabrir un chat). */
type BackfillPayloadShape = { chatJid: string };

export interface ChatCounts {
  total: number;
  complete: number;
  importing: number;
  pending: number;
  partial: number;
  pendienteDeRed: number;
}

/**
 * Definición de la tabla de chats. Se usa al crear la base y al reconstruirla al migrar (ver migrarEsquema): SQLite no
 * cambia un CHECK, así que una base anterior se copia a una tabla nueva con esta definición.
 * El CHECK de motivo exige motivo a partial y a pendiente_de_red (docs/diseno-pipeline.md §2.1). No lo exige a pending
 * ni a importing (un recorrido en curso no tiene motivo: service.ts, pending→importing), ni a complete, que lleva
 * completo_segun_whatsapp por convención y que la migración siempre escribe.
 */
function definicionChats(nombre: string): string {
  return `CREATE TABLE IF NOT EXISTS ${nombre} (
  jid TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('individual', 'group')),
  display_name TEXT,
  display_name_marca INTEGER,
  oldest_key TEXT,
  oldest_ts INTEGER,
  newest_ts INTEGER,
  state TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'importing', 'complete', 'partial', 'pendiente_de_red')),
  messages_imported INTEGER NOT NULL DEFAULT 0,
  motivo TEXT,
  ancla_superior_key TEXT,
  ancla_superior_ts INTEGER,
  completo_backfill INTEGER NOT NULL DEFAULT 0,
  wa_conversation_ts INTEGER,
  huecos_no_verificables TEXT,
  CHECK (state IN ('pending', 'importing', 'complete') OR motivo IS NOT NULL)
);`;
}

/** Índices de history_queue. DROP TABLE se los lleva: la reconstrucción de la cola los vuelve a crear con esta lista. */
const INDICES_COLA = `
CREATE INDEX IF NOT EXISTS history_queue_due ON history_queue (status, next_attempt_at);
-- Cuarentena por chat (D71, P2): solo las filas sin_hora, indexadas por el chat de su WAMessage.
CREATE INDEX IF NOT EXISTS history_queue_sin_hora ON history_queue (json_extract(payload, '$.chatJid')) WHERE status = 'sin_hora';`;

/**
 * Definición de history_queue. `sin_hora` es la cuarentena de D71: un mensaje de historial sin hora válida con su WAMessage
 * completo, que nunca se reclama ni se fecha. Una base anterior no lo admite: ver reconstruirCola.
 */
function definicionCola(nombre: string): string {
  return `CREATE TABLE IF NOT EXISTS ${nombre} (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'media', 'backfill_chat')),
  natural_key TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'running', 'done', 'dead', 'sin_hora')),
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  fase TEXT
);`;
}

const SCHEMA = `
${definicionCola("history_queue")}
${INDICES_COLA}

${definicionChats("history_chats")}

CREATE TABLE IF NOT EXISTS history_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Nombres por JID que llegan por contactos (no son chats: no disparan backfill).
CREATE TABLE IF NOT EXISTS history_names (
  jid TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('address_book', 'push_name')),
  rango INTEGER,
  marca INTEGER,
  updated_at INTEGER NOT NULL
);

-- Etapa del historial por chat (D142). Los mensajes de historial esperan aquí hasta que el chat termina su recorrido
-- (ver flushStage): así pasan a la cola en orden ascendente. Los casos fuera de orden (tiempo real anterior, tope por chat)
-- los coloca el núcleo (D112): el resultado no cambia, solo el coste de renumerar.
-- La clave natural es la de history_queue: una página repetida (reanudación) no se duplica.
CREATE TABLE IF NOT EXISTS history_stage (
  chat_jid TEXT NOT NULL,
  natural_key TEXT NOT NULL,
  instant_ms INTEGER NOT NULL,
  provider_message_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('message', 'media')),
  payload TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (chat_jid, natural_key)
);
CREATE INDEX IF NOT EXISTS history_stage_orden ON history_stage (chat_jid, instant_ms, provider_message_id, natural_key);
-- Chats con un tramo de recuperación en curso (D142): su etapa no se vuelca hasta que el tramo termina, o el orden de sus
-- páginas se rompe. Persiste: un tramo interrumpido retiene su etapa hasta que se reanude y termine.
CREATE TABLE IF NOT EXISTS history_stage_retenida (
  chat_jid TEXT PRIMARY KEY,
  created_at INTEGER NOT NULL
);
`;

/** Filas de la etapa que se pasan a la cola por lote (acota la memoria de un chat grande al volcarlo). */
const LOTE_ETAPA = 500;

type Row = Record<string, SQLOutputValue>;

function toItem(row: Row): QueueItem {
  return {
    id: Number(row.id),
    kind: row.kind as QueueKind,
    naturalKey: String(row.natural_key),
    payload: String(row.payload),
    status: row.status as QueueStatus,
    attempts: Number(row.attempts),
    nextAttemptAt: Number(row.next_attempt_at),
    lastError: row.last_error === null ? null : String(row.last_error),
    createdAt: Number(row.created_at),
    fase: parseFase(row.fase === null || row.fase === undefined ? null : String(row.fase)),
  };
}

function toChat(row: Row): ChatRow {
  return {
    jid: String(row.jid),
    kind: row.kind as ChatKind,
    displayName: row.display_name === null ? null : String(row.display_name),
    displayNameMarca: row.display_name_marca === null || row.display_name_marca === undefined ? null : Number(row.display_name_marca),
    oldestKey: row.oldest_key === null ? null : String(row.oldest_key),
    oldestTs: row.oldest_ts === null ? null : Number(row.oldest_ts),
    newestTs: row.newest_ts === null ? null : Number(row.newest_ts),
    state: row.state as ChatState,
    motivo: row.motivo === null || row.motivo === undefined ? null : String(row.motivo),
    messagesImported: Number(row.messages_imported),
    anclaSuperiorKey: row.ancla_superior_key === null || row.ancla_superior_key === undefined ? null : String(row.ancla_superior_key),
    anclaSuperiorTs: row.ancla_superior_ts === null || row.ancla_superior_ts === undefined ? null : Number(row.ancla_superior_ts),
    completoBackfill: Number(row.completo_backfill ?? 0) === 1,
    waConversationTs: row.wa_conversation_ts === null || row.wa_conversation_ts === undefined ? null : Number(row.wa_conversation_ts),
    huecosNoVerificables:
      row.huecos_no_verificables === null || row.huecos_no_verificables === undefined ? null : String(row.huecos_no_verificables),
  };
}

/** Clave JSON de un mensaje propio (fromMe verdadero). Una clave sin fromMe cuenta como recibida, igual que en el servicio. */
export function esClavePropia(keyJson: string): boolean {
  return (JSON.parse(keyJson) as { fromMe?: unknown }).fromMe === true;
}

/** Ancla válida (DP6, D50): el cursor es un mensaje recibido con marca válida. El mensaje propio no cuenta como ancla. */
export function tieneAnclaValida(chat: Pick<ChatRow, "oldestKey" | "oldestTs">): boolean {
  return chat.oldestKey !== null && chat.oldestTs !== null && !esClavePropia(chat.oldestKey);
}

/** Lo que la migración sabe de un chat antes de reevaluarlo (ver decidirMigracionChat). */
export interface ChatAntiguo {
  state: ChatState;
  motivo: string | null;
  oldestKey: string | null;
  oldestTs: number | null;
  /** Hay una respuesta de recorrido: su fila backfill|jid está hecha (cerrarRecorrido la marca junto al cierre). */
  recorrido: boolean;
  /** Hay mensajes en cuarentena de hora (sin_hora) de este chat (D71, P2). */
  incidenciaHora: boolean;
}

/** Resultado de la reevaluación. `recorrer` indica que el chat necesita su backfill en la cola. */
export interface DecisionMigracion {
  state: ChatState;
  motivo: string | null;
  recorrer: boolean;
}

/**
 * Reevaluación de un chat al migrar (unidad 3a2; DP6, I-C1, D3, D50, D71). Reglas:
 *  - Sin ancla válida no hay recorrido posible: partial con sin_ancla_valida (DP6). Vale para complete, partial y
 *    pendiente_de_red. Sus filas se conservan.
 *  - complete exige ancla válida y una respuesta de recorrido (I-C1). Sin respuesta, el chat vuelve a pending y se recorre.
 *    Con mensajes en cuarentena de hora no puede quedar complete (D71, P2): partial con hora_invalida.
 *  - partial sin motivo, o con sin_ancla_valida y ancla válida, vuelve a pending y se recorre (transición de §2.1).
 *    Los demás motivos de partial se conservan.
 *  - pendiente_de_red sin motivo recibe sin_bloque_on_demand (transición importing→pendiente_de_red).
 *  - pending e importing no cambian. importing no tiene motivo (ver definicionChats).
 */
export function decidirMigracionChat(chat: ChatAntiguo): DecisionMigracion {
  const sinAncla: DecisionMigracion = { state: "partial", motivo: "sin_ancla_valida", recorrer: false };
  switch (chat.state) {
    case "pending":
    case "importing":
      return { state: chat.state, motivo: chat.motivo, recorrer: false };
    case "complete":
      if (!tieneAnclaValida(chat)) return sinAncla;
      if (!chat.recorrido) return { state: "pending", motivo: null, recorrer: true };
      if (chat.incidenciaHora) return { state: "partial", motivo: "hora_invalida", recorrer: false };
      return { state: "complete", motivo: "completo_segun_whatsapp", recorrer: false };
    case "partial":
      if (!tieneAnclaValida(chat)) return sinAncla;
      if (chat.motivo === null || chat.motivo === "sin_ancla_valida") return { state: "pending", motivo: null, recorrer: true };
      return { state: "partial", motivo: chat.motivo, recorrer: false };
    case "pendiente_de_red":
      if (!tieneAnclaValida(chat)) return sinAncla;
      return { state: "pendiente_de_red", motivo: chat.motivo ?? "sin_bloque_on_demand", recorrer: false };
  }
}

/** Opciones del constructor de HistoryStore. */
export interface OpcionesHistorial {
  /** Solo lectura (diagnóstico y --dry-run): no crea ni migra nada. */
  readOnly?: boolean;
  /**
   * Gancho de prueba: se llama antes de reconstruir la cola ("cola") y los chats ("chats"), dentro de la transacción de
   * migración. Si lanza, la migración se revierte entera.
   */
  alPasoMigracion?: (paso: "cola" | "chats" | "completitud") => void;
}

function textoONulo(valor: SQLOutputValue): string | null {
  return valor === null ? null : String(valor);
}

function numeroONulo(valor: SQLOutputValue): number | null {
  return valor === null ? null : Number(valor);
}

/** Clave de history_meta que marca el recálculo único de la completitud (D120). */
const CLAVE_RECALCULO_COMPLETITUD = "recalculo_completitud";

/** Columnas de history_chats que lee la reconstrucción (motivo es NULL si la base no lo tenía). */
interface FilaChatAntigua extends Row {
  jid: SQLOutputValue;
  kind: SQLOutputValue;
  display_name: SQLOutputValue;
  display_name_marca: SQLOutputValue;
  oldest_key: SQLOutputValue;
  oldest_ts: SQLOutputValue;
  newest_ts: SQLOutputValue;
  state: SQLOutputValue;
  messages_imported: SQLOutputValue;
  motivo: SQLOutputValue;
  ancla_superior_key: SQLOutputValue;
  ancla_superior_ts: SQLOutputValue;
}

/** Trozos de como mucho `tamano` elementos: SQLite limita los parámetros de una sentencia. */
function porLotes<T>(lista: readonly T[], tamano = 500): T[][] {
  const salida: T[][] = [];
  for (let i = 0; i < lista.length; i += tamano) salida.push(lista.slice(i, i + tamano));
  return salida;
}

export class HistoryStore {
  private readonly db: DatabaseSync;
  /** Filas en la etapa de cada chat (tope por chat, D142). Se recarga al arrancar desde history_stage. */
  private readonly stageCounts = new Map<string, number>();

  /**
   * `file` = ":memory:" para tests. `readOnly` abre la base en solo lectura (diagnóstico y `--dry-run`): no
   * cambia el modo WAL, no aplica el esquema ni las migraciones, y SQLite rechaza cualquier escritura.
   * Si la migración falla, la base queda como estaba y el constructor lanza un error que nombra el paso (migrarEsquema).
   */
  constructor(file: string, options: OpcionesHistorial = {}) {
    if (options.readOnly) {
      this.db = new DatabaseSync(file, { readOnly: true });
      this.db.exec("PRAGMA busy_timeout = 5000;");
      return;
    }
    if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;");
    try {
      this.migrarEsquema(options.alPasoMigracion);
    } catch (error) {
      this.db.close();
      throw error;
    }
    for (const fila of this.db.prepare("SELECT chat_jid, COUNT(*) AS n FROM history_stage GROUP BY chat_jid").all() as Row[]) {
      this.stageCounts.set(String(fila.chat_jid), Number(fila.n));
    }
  }

  /**
   * Crea el esquema y lo lleva a la versión actual en UNA transacción (BEGIN IMMEDIATE). Si un paso falla, SQLite revierte
   * todo, también las DDL, y el arranque lanza un error que nombra el paso: no queda una base a medias. Las bases
   * anteriores se reconocen por la definición guardada en sqlite_master:
   *  - sin 'sin_hora' en history_queue (unidad 3b, D71): se reconstruye la cola conservando ids y secuencia;
   *  - sin "motivo IS NOT NULL" en history_chats (anteriores a la unidad 3a2): se reconstruyen los chats y se reevalúan
   *    con decidirMigracionChat. Así también se corrigen los chats que la migración de 3a dejó sin motivo.
   */
  private migrarEsquema(alPaso?: (paso: "cola" | "chats" | "completitud") => void): void {
    let paso = "esquema";
    let abierta = false;
    try {
      this.db.exec("BEGIN IMMEDIATE");
      abierta = true;
      this.db.exec(SCHEMA);
      this.anadirColumnas();
      if (!this.definicionDe("history_queue").includes("'sin_hora'")) {
        paso = "cola";
        alPaso?.("cola");
        this.reconstruirCola();
      }
      if (!this.definicionDe("history_chats").includes("motivo IS NOT NULL")) {
        paso = "chats";
        alPaso?.("chats");
        this.reconstruirChats(Date.now());
      }
      // Recálculo único de la completitud (D120): corrige las marcas de armado sin tráfico que dejó U4 (D119).
      if (this.getMeta(CLAVE_RECALCULO_COMPLETITUD) === null) {
        paso = "completitud";
        alPaso?.("completitud");
        this.recalcularCompletitud();
        this.setMeta(CLAVE_RECALCULO_COMPLETITUD, "d120");
      }
      this.db.exec("COMMIT");
      abierta = false;
    } catch (error) {
      if (abierta) this.revertir();
      const causa = error instanceof Error ? error.message : String(error);
      throw new Error(
        `historial: la migración del esquema falló en el paso "${paso}"; se revirtió entera y el gateway no arranca hasta corregirla. Causa: ${causa}`,
        { cause: error },
      );
    }
  }

  /** Deshace la transacción de migración. Si SQLite ya la cerró (el error vino de COMMIT), no hay nada que deshacer. */
  private revertir(): void {
    try {
      this.db.exec("ROLLBACK");
    } catch {
      // Sin transacción activa: el error original es el que importa.
    }
  }

  /** Sentencia CREATE de una tabla tal como quedó en la base (vacía si no existe). */
  private definicionDe(tabla: string): string {
    const fila = this.db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(tabla) as Row | undefined;
    return String(fila?.sql ?? "");
  }

  /** Migraciones aditivas: columnas que las bases anteriores no tienen (CREATE TABLE IF NOT EXISTS no las añade). */
  private anadirColumnas(): void {
    const columnas = (tabla: string): string[] => (this.db.prepare(`PRAGMA table_info(${tabla})`).all() as Row[]).map((c) => String(c.name));
    if (!columnas("history_chats").includes("newest_ts")) this.db.exec("ALTER TABLE history_chats ADD COLUMN newest_ts INTEGER");
    // Ancla superior de la recuperación tras un apagón (recuperacion.ts). Aditivo: las filas anteriores quedan a NULL.
    if (!columnas("history_chats").includes("ancla_superior_key")) this.db.exec("ALTER TABLE history_chats ADD COLUMN ancla_superior_key TEXT");
    if (!columnas("history_chats").includes("ancla_superior_ts")) this.db.exec("ALTER TABLE history_chats ADD COLUMN ancla_superior_ts INTEGER");
    // Backfill antiguo completo (D116). Las filas complete anteriores lo estaban por el backfill: se marcan aquí.
    if (!columnas("history_chats").includes("completo_backfill")) {
      this.db.exec("ALTER TABLE history_chats ADD COLUMN completo_backfill INTEGER NOT NULL DEFAULT 0");
      this.db.exec("UPDATE history_chats SET completo_backfill = 1 WHERE state = 'complete'");
    }
    // La fase de los medios (diseño §2.3). Las bases anteriores no la tienen.
    if (!columnas("history_queue").includes("fase")) this.db.exec("ALTER TABLE history_queue ADD COLUMN fase TEXT");
    // Unidad 2b (DP2): rango y marca por nombre. Las filas anteriores quedan sin rango ni marca (cuentan 0).
    if (!columnas("history_chats").includes("display_name_marca")) this.db.exec("ALTER TABLE history_chats ADD COLUMN display_name_marca INTEGER");
    if (!columnas("history_names").includes("rango")) this.db.exec("ALTER TABLE history_names ADD COLUMN rango INTEGER");
    if (!columnas("history_names").includes("marca")) this.db.exec("ALTER TABLE history_names ADD COLUMN marca INTEGER");
    // R5: actividad del chat según WhatsApp y motivo de no verificable. Aditivo: las filas anteriores quedan a NULL.
    if (!columnas("history_chats").includes("wa_conversation_ts")) this.db.exec("ALTER TABLE history_chats ADD COLUMN wa_conversation_ts INTEGER");
    if (!columnas("history_chats").includes("huecos_no_verificables")) this.db.exec("ALTER TABLE history_chats ADD COLUMN huecos_no_verificables TEXT");
  }

  /**
   * Reconstruye history_chats con la definición actual y reevalúa cada chat (decidirMigracionChat). Cada chat se inserta una
   * vez con su estado final, así que ninguna fila se pierde ni incumple el CHECK de motivo. Un chat que vuelve a recorrerse
   * recibe su backfill en la cola (reencolarBackfill). Va dentro de la transacción de migrarEsquema.
   */
  private reconstruirChats(ahora: number): void {
    const columnas = (this.db.prepare("PRAGMA table_info(history_chats)").all() as Row[]).map((c) => String(c.name));
    const motivo = columnas.includes("motivo") ? "motivo" : "NULL";
    const antiguas = this.db
      .prepare(
        `SELECT jid, kind, display_name, display_name_marca, oldest_key, oldest_ts, newest_ts, state, messages_imported, ${motivo} AS motivo,
                ancla_superior_key, ancla_superior_ts
         FROM history_chats`,
      )
      .all() as FilaChatAntigua[];
    this.db.exec(definicionChats("history_chats_nueva"));
    const insertar = this.db.prepare(
      `INSERT INTO history_chats_nueva (jid, kind, display_name, display_name_marca, oldest_key, oldest_ts, newest_ts, state, motivo, messages_imported, ancla_superior_key, ancla_superior_ts, completo_backfill)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const fila of antiguas) {
      const jid = String(fila.jid);
      const decision = decidirMigracionChat({
        state: String(fila.state) as ChatState,
        motivo: textoONulo(fila.motivo),
        oldestKey: textoONulo(fila.oldest_key),
        oldestTs: numeroONulo(fila.oldest_ts),
        recorrido: this.tieneRecorrido(jid),
        incidenciaHora: this.tieneIncidenciaHora(jid),
      });
      if (decision.recorrer) this.reencolarBackfill(jid, ahora);
      // Las bases anteriores no tienen recuperación: su estado complete es el del backfill (D116).
      insertar.run(
        jid,
        fila.kind,
        fila.display_name,
        fila.display_name_marca,
        fila.oldest_key,
        fila.oldest_ts,
        fila.newest_ts,
        decision.state,
        decision.motivo,
        fila.messages_imported,
        fila.ancla_superior_key,
        fila.ancla_superior_ts,
        decision.state === "complete" ? 1 : 0,
      );
    }
    this.db.exec("DROP TABLE history_chats");
    this.db.exec("ALTER TABLE history_chats_nueva RENAME TO history_chats");
  }

  /**
   * Recalcula el estado de cada chat desde completo_backfill y los huecos registrados (D120, decidirRecalculoCompletitud).
   * No toca mensajes ni la cola. Idempotente: una segunda pasada no cambia nada. Devuelve cuántos chats cambiaron.
   */
  recalcularCompletitud(): number {
    let cambios = 0;
    for (const chat of this.allChats()) {
      const datos: DatosCompletitud = {
        state: chat.state,
        motivo: chat.motivo,
        completoBackfill: chat.completoBackfill,
        anclaSuperiorKey: chat.anclaSuperiorKey,
        anclaSuperiorTs: chat.anclaSuperiorTs,
        waConversationTs: chat.waConversationTs,
        newestTs: chat.newestTs,
      };
      const nuevo = decidirRecalculoCompletitud(datos, this.tieneIncidenciaHora(chat.jid));
      if (nuevo.state === chat.state && nuevo.motivo === chat.motivo) continue;
      this.db.prepare("UPDATE history_chats SET state = ?, motivo = ? WHERE jid = ?").run(nuevo.state, nuevo.motivo, chat.jid);
      cambios += 1;
    }
    return cambios;
  }

  /** Hay una respuesta de recorrido del chat: su fila backfill|jid está hecha. La usa la migración. */
  private tieneRecorrido(jid: string): boolean {
    return this.db.prepare("SELECT 1 AS hay FROM history_queue WHERE natural_key = ? AND status = 'done'").get(`backfill|${jid}`) !== undefined;
  }

  close(): void {
    this.db.close();
  }

  /**
   * Guarda un mensaje de historial en la etapa de su chat (D142) en vez de encolarlo. La clave natural es la de la cola:
   * si la cola ya tiene ese elemento, o la etapa ya lo guarda, no se añade. Devuelve true solo si la fila es nueva.
   */
  stage(
    chatJid: string,
    naturalKey: string,
    instantMs: number,
    providerMessageId: string,
    kind: "message" | "media",
    payload: unknown,
    now: number,
  ): boolean {
    const result = this.db
      .prepare(
        `INSERT OR IGNORE INTO history_stage (chat_jid, natural_key, instant_ms, provider_message_id, kind, payload, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?
         WHERE NOT EXISTS (SELECT 1 FROM history_queue WHERE natural_key = ?)`,
      )
      .run(chatJid, naturalKey, instantMs, providerMessageId, kind, JSON.stringify(payload), now, naturalKey);
    const nueva = Number(result.changes) > 0;
    if (nueva) this.stageCounts.set(chatJid, (this.stageCounts.get(chatJid) ?? 0) + 1);
    return nueva;
  }

  /** Filas de la etapa de un chat (tope por chat, D142). */
  stagedCount(chatJid: string): number {
    return this.stageCounts.get(chatJid) ?? 0;
  }

  /**
   * Pasa la etapa de un chat a la cola en orden ascendente (instante, luego providerMessageId, luego clave natural), en una
   * sola transacción: si se corta, nada cambia y la etapa sigue. Con la cola reclamando por (next_attempt_at, id) y todas
   * las filas con el mismo instante de vencimiento, el orden de entrega es el de inserción. Devuelve las filas que
   * entraron en la cola (las que ya estaban en la cola se ignoran).
   */
  flushStage(chatJid: string, now: number): number {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const insertar = this.db.prepare(
        "INSERT OR IGNORE INTO history_queue (kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, 'pending', 0, ?, ?)",
      );
      const lote = this.db.prepare(
        `SELECT instant_ms, provider_message_id, natural_key, kind, payload FROM history_stage
         WHERE chat_jid = ? AND (instant_ms, provider_message_id, natural_key) > (?, ?, ?)
         ORDER BY instant_ms, provider_message_id, natural_key LIMIT ${LOTE_ETAPA}`,
      );
      let entran = 0;
      let cursor: [number, string, string] = [Number.MIN_SAFE_INTEGER, "", ""];
      for (;;) {
        const filas = lote.all(chatJid, ...cursor) as Row[];
        if (filas.length === 0) break;
        for (const fila of filas) {
          entran += Number(insertar.run(String(fila.kind), String(fila.natural_key), String(fila.payload), now, now).changes);
        }
        const ultima = filas[filas.length - 1]!;
        cursor = [Number(ultima.instant_ms), String(ultima.provider_message_id), String(ultima.natural_key)];
      }
      this.db.prepare("DELETE FROM history_stage WHERE chat_jid = ?").run(chatJid);
      this.db.exec("COMMIT");
      this.stageCounts.delete(chatJid);
      return entran;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // Sin transacción activa: el error original es el que importa.
      }
      throw error;
    }
  }

  /** Chats con etapa que ya pueden volcarse: no tienen backfill pendiente ni en curso (también si el backfill murió). */
  stagedChatsListos(): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT s.chat_jid AS jid FROM history_stage s
           WHERE NOT EXISTS (
             SELECT 1 FROM history_queue q
             WHERE q.kind = 'backfill_chat' AND q.natural_key = 'backfill|' || s.chat_jid AND q.status IN ('pending', 'running')
           )
           AND NOT EXISTS (SELECT 1 FROM history_stage_retenida r WHERE r.chat_jid = s.chat_jid)`,
        )
        .all() as Row[]
    ).map((fila) => String(fila.jid));
  }

  /** Retiene la etapa de un chat mientras su tramo de recuperación recorre páginas (D142). */
  retenerEtapa(chatJid: string, now: number): void {
    this.db.prepare("INSERT OR IGNORE INTO history_stage_retenida (chat_jid, created_at) VALUES (?, ?)").run(chatJid, now);
  }

  /** Libera la retención de un chat. No vuelca nada: el servicio lo hace después. */
  liberarEtapa(chatJid: string): void {
    this.db.prepare("DELETE FROM history_stage_retenida WHERE chat_jid = ?").run(chatJid);
  }

  /** Si la etapa del chat está retenida por un tramo de recuperación (D142). */
  etapaRetenida(chatJid: string): boolean {
    return this.db.prepare("SELECT 1 AS r FROM history_stage_retenida WHERE chat_jid = ? LIMIT 1").get(chatJid) !== undefined;
  }

  /** Si la etapa ya guarda esta clave natural (el mismo mensaje llegó antes por historial). */
  estaEnEtapa(naturalKey: string): boolean {
    return this.db.prepare("SELECT 1 AS e FROM history_stage WHERE natural_key = ? LIMIT 1").get(naturalKey) !== undefined;
  }

  /** Si el chat tiene su backfill pendiente o en curso (su etapa no debe volcarse todavía). */
  backfillActivo(chatJid: string): boolean {
    const fila = this.db
      .prepare(
        "SELECT 1 AS activo FROM history_queue WHERE kind = 'backfill_chat' AND natural_key = ? AND status IN ('pending', 'running') LIMIT 1",
      )
      .get(`backfill|${chatJid}`) as Row | undefined;
    return fila !== undefined;
  }

  /** Encola un elemento. Devuelve false si la clave natural ya existía (no se duplica). */
  enqueue(kind: QueueKind, naturalKey: string, payload: unknown, now: number): boolean {
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO history_queue (kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES (?, ?, ?, 'pending', 0, ?, ?)",
      )
      .run(kind, naturalKey, JSON.stringify(payload), now, now);
    return Number(result.changes) > 0;
  }

  /**
   * Guarda un mensaje de historial sin hora válida en cuarentena (D71): estado sin_hora desde el principio, así que nunca se
   * reclama ni cuenta como pendiente. Devuelve true solo si la fila es nueva (una captura repetida no suma).
   */
  enqueueSinHora(naturalKey: string, payload: unknown, now: number): boolean {
    const result = this.db
      .prepare(
        "INSERT OR IGNORE INTO history_queue (kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES ('message', ?, ?, 'sin_hora', 0, ?, ?)",
      )
      .run(naturalKey, JSON.stringify(payload), now, now);
    return Number(result.changes) > 0;
  }

  /**
   * Reclama atómicamente el siguiente elemento vencido de los tipos indicados. Orden: primero el
   * que lleva más tiempo esperando (`next_attempt_at`) y, a igualdad, el de inserción. Así un
   * elemento que se reprograma (bloque de backfill completado o reintento) pasa al final de la fila
   * y no vuelve a ganar el turno mientras haya otros vencidos (sin esto, un chat atascado o muy largo
   * acaparaba el backfill y el resto no avanzaba).
   * Incrementa `attempts`: cada reclamación cuenta como un intento.
   */
  claim(kinds: readonly QueueKind[], now: number, origen?: "realtime"): QueueItem | null {
    if (kinds.length === 0) return null;
    const placeholders = kinds.map(() => "?").join(", ");
    // `origen`: solo los elementos de ese origen (el tiempo real, D140, se reclama aunque la importación esté pausada).
    const filtroOrigen = origen ? "AND json_extract(payload, '$.event.origin') = ?" : "";
    const row = this.db
      .prepare(
        `UPDATE history_queue SET status = 'running', attempts = attempts + 1
         WHERE id = (
           SELECT id FROM history_queue
           WHERE status = 'pending' AND next_attempt_at <= ? AND kind IN (${placeholders}) ${filtroOrigen}
           ORDER BY next_attempt_at, id LIMIT 1
         )
         RETURNING *`,
      )
      .get(now, ...kinds, ...(origen ? [origen] : [])) as Row | undefined;
    return row ? toItem(row) : null;
  }

  /** Elemento de la cola por su clave natural (diagnóstico y pruebas). */
  itemByKey(naturalKey: string): QueueItem | null {
    const row = this.db.prepare("SELECT * FROM history_queue WHERE natural_key = ?").get(naturalKey) as Row | undefined;
    return row ? toItem(row) : null;
  }

  /** Marca como hecho. */
  complete(id: number): void {
    this.db.prepare("UPDATE history_queue SET status = 'done', last_error = NULL WHERE id = ?").run(id);
  }

  /** Vuelve a pendiente con un nuevo instante de reintento (el intento sí cuenta). */
  retryLater(id: number, nextAttemptAt: number, error: string): void {
    this.db
      .prepare("UPDATE history_queue SET status = 'pending', next_attempt_at = ?, last_error = ? WHERE id = ?")
      .run(nextAttemptAt, error, id);
  }

  /** Vuelve a pendiente sin contar el intento (fallo de infraestructura, no del elemento). */
  release(id: number, nextAttemptAt: number, error: string): void {
    this.db
      .prepare(
        "UPDATE history_queue SET status = 'pending', attempts = MAX(attempts - 1, 0), next_attempt_at = ?, last_error = ? WHERE id = ?",
      )
      .run(nextAttemptAt, error, id);
  }

  /** Reprograma un bloque ya completado (backfill): pendiente, sin acumular intentos. */
  requeue(id: number, nextAttemptAt: number): void {
    this.db
      .prepare("UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE id = ?")
      .run(nextAttemptAt, id);
  }

  dead(id: number, error: string): void {
    this.db.prepare("UPDATE history_queue SET status = 'dead', last_error = ? WHERE id = ?").run(error, id);
  }

  /** Fase de un medio por id (la guardada en la base, la más reciente). Null si no tiene fase. */
  faseDe(id: number): FaseMedio | null {
    const row = this.db.prepare("SELECT fase FROM history_queue WHERE id = ?").get(id) as Row | undefined;
    return row ? parseFase(row.fase === null || row.fase === undefined ? null : String(row.fase)) : null;
  }

  /** Guarda la fase de un medio. No cambia su estado de cola. */
  guardarFase(id: number, fase: FaseMedio): void {
    this.db.prepare("UPDATE history_queue SET fase = ? WHERE id = ?").run(JSON.stringify(fase), id);
  }

  /** Guarda la fase y el payload de un medio (p. ej. la versión que llegó del teléfono, con su WAMessage). */
  guardarFaseYPayload(id: number, fase: FaseMedio, payload: string): void {
    this.db.prepare("UPDATE history_queue SET fase = ?, payload = ? WHERE id = ?").run(JSON.stringify(fase), payload, id);
  }

  /** Cierra un medio con su fase final (disponible o no_disponible): queda hecho, con su causa y sin fase viva. */
  completarMedio(id: number, fase: FaseMedio): void {
    this.db.prepare("UPDATE history_queue SET status = 'done', last_error = NULL, fase = ? WHERE id = ?").run(JSON.stringify(fase), id);
  }

  /** Tras reinicio: los elementos `running` se interrumpieron; vuelven a pendiente sin contar el intento. */
  recoverRunning(now: number): number {
    const result = this.db
      .prepare(
        "UPDATE history_queue SET status = 'pending', attempts = MAX(attempts - 1, 0), next_attempt_at = ? WHERE status = 'running'",
      )
      .run(now);
    return Number(result.changes);
  }

  /**
   * Reabre los chats parciales por fallo: su elemento de backfill `dead` vuelve a pendiente (sin
   * intentos) y el chat pasa a pendiente. Los parciales por límite de profundidad (elemento `done`)
   * no se tocan. Devuelve cuántos elementos revivieron.
   */
  reviveFailedBackfill(now: number): number {
    const result = this.db
      .prepare(
        `UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL
         WHERE status = 'dead' AND kind = 'backfill_chat' AND json_extract(payload, '$.chatJid') IN (
           SELECT jid FROM history_chats WHERE state = 'partial'
         )`,
      )
      .run(now);
    this.reopenPartialChats();
    return Number(result.changes);
  }

  /** Reintento manual de los `dead`: vuelven a pendiente con intentos a cero. */
  retryDead(now: number): number {
    const result = this.db
      .prepare(
        "UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE status = 'dead'",
      )
      .run(now);
    return Number(result.changes);
  }

  /** Medios ya hechos (`done`) con id >= `desde`: lo que `requeueMediaDoneFrom` volvería a pendiente. */
  countMediaDoneFrom(desde: number): number {
    const row = this.db
      .prepare("SELECT COUNT(*) AS n FROM history_queue WHERE status = 'done' AND kind = 'media' AND id >= ?")
      .get(desde) as Row;
    return Number(row.n);
  }

  /**
   * Vuelve a pendiente los medios hechos con id >= `desde`, sin contar intentos: el carril de medios los procesa
   * de nuevo con el código actual. La fase se borra: el medio empieza su camino otra vez (D1). Un solo UPDATE
   * (atómico). Solo toca `done` de tipo medio. Devuelve cuántos cambió.
   */
  requeueMediaDoneFrom(desde: number, now: number): number {
    const result = this.db
      .prepare(
        "UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL, fase = NULL WHERE status = 'done' AND kind = 'media' AND id >= ?",
      )
      .run(now, desde);
    return Number(result.changes);
  }

  /** Estado de los elementos con esas ids (solo las que existen). Trocea la consulta para no pasar del límite de parámetros. */
  queueItemsByIds(ids: readonly number[]): Array<{ id: number; kind: QueueKind; status: QueueStatus }> {
    const salida: Array<{ id: number; kind: QueueKind; status: QueueStatus }> = [];
    for (const lote of porLotes(ids)) {
      const marcas = lote.map(() => "?").join(", ");
      const rows = this.db.prepare(`SELECT id, kind, status FROM history_queue WHERE id IN (${marcas})`).all(...lote) as Row[];
      for (const row of rows) {
        salida.push({ id: Number(row.id), kind: row.kind as QueueKind, status: row.status as QueueStatus });
      }
    }
    return salida;
  }

  /**
   * Vuelve a pendiente los medios con esas ids que estén `done` o `dead` (sin contar intentos). Cualquier otra fila
   * (mensajes, pendientes, en curso) no se toca. Devuelve cuántas cambiaron. Una transacción para todos los lotes.
   */
  requeueMediaByIds(ids: readonly number[], now: number): number {
    let cambiados = 0;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const lote of porLotes(ids)) {
        const marcas = lote.map(() => "?").join(", ");
        const result = this.db
          .prepare(
            `UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL, fase = NULL
             WHERE kind = 'media' AND status IN ('done', 'dead') AND id IN (${marcas})`,
          )
          .run(now, ...lote);
        cambiados += Number(result.changes);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return cambiados;
  }

  /**
   * Reconstruye history_queue con el estado sin_hora y copia todas sus filas con sus ids. La secuencia AUTOINCREMENT no
   * retrocede: un id ya usado no vuelve a asignarse aunque su fila se borrara. Va dentro de la transacción de migrarEsquema.
   */
  private reconstruirCola(): void {
    const secuencia = this.db.prepare("SELECT seq FROM sqlite_sequence WHERE name = 'history_queue'").get() as Row | undefined;
    const maximo = this.db.prepare("SELECT COALESCE(MAX(id), 0) AS m FROM history_queue").get() as Row;
    this.db.exec(definicionCola("history_queue_nueva"));
    this.db.exec(
      `INSERT INTO history_queue_nueva (id, kind, natural_key, payload, status, attempts, next_attempt_at, last_error, created_at, fase)
       SELECT id, kind, natural_key, payload, status, attempts, next_attempt_at, last_error, created_at, fase FROM history_queue`,
    );
    // La inserción con ids explícitos fija la secuencia en el mayor id copiado; se conserva la de la tabla anterior si era mayor.
    this.db.exec("DELETE FROM sqlite_sequence WHERE name = 'history_queue_nueva'");
    this.db
      .prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('history_queue_nueva', ?)")
      .run(Math.max(Number(secuencia?.seq ?? 0), Number(maximo.m)));
    this.db.exec("DROP TABLE history_queue");
    this.db.exec("ALTER TABLE history_queue_nueva RENAME TO history_queue");
    this.db.exec(INDICES_COLA);
  }

  /**
   * Hay mensajes en cuarentena de hora (sin_hora) de este chat (D71, P2): mientras los haya, el chat no puede quedar complete.
   * Usa el índice parcial history_queue_sin_hora.
   */
  tieneIncidenciaHora(chatJid: string): boolean {
    const fila = this.db
      .prepare("SELECT 1 AS hay FROM history_queue WHERE status = 'sin_hora' AND json_extract(payload, '$.chatJid') = ? LIMIT 1")
      .get(chatJid);
    return fila !== undefined;
  }

  queueCounts(): Record<QueueStatus, number> {
    const counts: Record<QueueStatus, number> = { pending: 0, running: 0, done: 0, dead: 0, sin_hora: 0 };
    const rows = this.db.prepare("SELECT status, COUNT(*) AS n FROM history_queue GROUP BY status").all() as Row[];
    for (const row of rows) {
      counts[row.status as QueueStatus] = Number(row.n);
    }
    return counts;
  }

  /**
   * Contadores de la cola para el informe de pasada (D59, D60). Se cuentan en cada llamada, sin guardar nada:
   * - errores graves: elementos en estado dead, por tipo (D59 a);
   * - fallos: medios con causa final. Un detalle infra_agotada es fallo de infraestructura y no entra en los del
   *   teléfono (D59 b). Un medio en curso o disponible no es un fallo.
   */
  contadoresInforme(): ContadoresCola {
    const porTipo: ContadoresCola["colaDeadPorTipo"] = { message: 0, media: 0, backfill_chat: 0 };
    const muertos = this.db.prepare("SELECT kind, COUNT(*) AS n FROM history_queue WHERE status = 'dead' GROUP BY kind").all() as Row[];
    for (const fila of muertos) porTipo[fila.kind as QueueKind] = Number(fila.n);
    const medios = this.db
      .prepare(
        `SELECT
           COUNT(CASE WHEN json_extract(fase, '$.detalle') = 'infra_agotada' THEN 1 END) AS infra,
           COUNT(CASE WHEN coalesce(json_extract(fase, '$.detalle'), '') <> 'infra_agotada' THEN 1 END) AS telefono
         FROM history_queue
         WHERE kind = 'media' AND fase IS NOT NULL AND json_valid(fase) AND json_extract(fase, '$.causa') IS NOT NULL`,
      )
      .get() as Row;
    return {
      colaDead: porTipo.message + porTipo.media + porTipo.backfill_chat,
      colaDeadPorTipo: porTipo,
      fallosTelefono: Number(medios.telefono),
      fallosInfraestructura: Number(medios.infra),
    };
  }

  /**
   * Resumen por chat de los mensajes de la cola (tipo message/media, variante "msg"): cuántos siguen sin
   * terminar, cuántos están hechos (lo que el gateway dio por importado) y el más reciente hecho.
   * Una sola consulta para todos los chats; la reconciliación la usa para no mirar chats en curso.
   */
  messageIndex(): Map<string, MessageIndexEntry> {
    const rows = this.db
      .prepare(
        `SELECT status,
                json_extract(payload, '$.event.chatJid') AS jid,
                json_extract(payload, '$.event.providerMessageId') AS pid,
                json_extract(payload, '$.event.occurredAt') AS at
         FROM history_queue
         WHERE kind IN ('message', 'media') AND natural_key LIKE '%|msg' AND status <> 'sin_hora'`,
      )
      .all() as Row[];
    const index = new Map<string, MessageIndexEntry>();
    for (const row of rows) {
      const jid = row.jid === null ? null : String(row.jid);
      if (jid === null) continue;
      let entry = index.get(jid);
      if (!entry) {
        entry = { unsettled: 0, expected: 0, newestId: null, newestAt: null };
        index.set(jid, entry);
      }
      if (row.status === "pending" || row.status === "running") {
        entry.unsettled += 1;
      } else if (row.status === "done") {
        entry.expected += 1;
        const at = row.at === null ? null : String(row.at);
        if (at !== null && (entry.newestAt === null || at > entry.newestAt)) {
          entry.newestAt = at;
          entry.newestId = row.pid === null ? null : String(row.pid);
        }
      }
    }
    return index;
  }

  /**
   * Chat cerrado como `complete` (regla A: la sincronización terminó sin ancla) que luego recibió un ancla entrante
   * (cursor) y nunca tuvo elemento de backfill: su recorrido nunca corrió. Es la condición que decide la reapertura.
   */
  isUnwalkedChat(jid: string): boolean {
    const chat = this.getChat(jid);
    return chat !== null && chat.state === "complete" && chat.oldestKey !== null && this.itemByKey(`backfill|${jid}`) === null;
  }

  /**
   * Reabre un chat que nunca se recorrió (ver isUnwalkedChat): pasa a `pending` y se encola su backfill. Devuelve true
   * si lo reabrió.
   */
  reopenUnwalkedChat(jid: string, now: number): boolean {
    if (!this.isUnwalkedChat(jid)) return false;
    const encolado = this.enqueue("backfill_chat", `backfill|${jid}`, { chatJid: jid } satisfies BackfillPayloadShape, now);
    if (!encolado) return false;
    this.setChatState(jid, "pending");
    return true;
  }

  /**
   * Un chat partial por falta de ancla válida (DP6, D50) vuelve a pendiente cuando llega una ancla válida: su elemento de
   * backfill se reencola y el chat pasa a pendiente. Devuelve true si lo reabrió.
   */
  reabrirSinAncla(jid: string, now: number): boolean {
    const chat = this.getChat(jid);
    if (!chat || chat.state !== "partial" || chat.motivo !== "sin_ancla_valida" || !tieneAnclaValida(chat)) return false;
    this.reencolarBackfill(jid, now);
    this.setChatState(jid, "pending");
    return true;
  }

  /**
   * Un chat pendiente_de_red (D38) vuelve a pendiente al reconectar, y su recorrido se reanuda con la red viva. Un chat sin
   * cursor no tiene recorrido que reanudar: pasa a partial por falta de ancla. Devuelve cuántos reabrió.
   */
  reabrirPendientesDeRed(now: number): number {
    let reabiertos = 0;
    for (const chat of this.chatsInState("pendiente_de_red")) {
      if (chat.oldestKey === null) {
        this.setChatState(chat.jid, "partial", "sin_ancla_valida");
        continue;
      }
      this.reencolarBackfill(chat.jid, now);
      this.setChatState(chat.jid, "pending");
      reabiertos += 1;
    }
    return reabiertos;
  }

  /** Vuelve a pendiente el elemento de backfill del chat, o lo crea si no existe. Un elemento en curso no se toca. */
  private reencolarBackfill(jid: string, now: number): void {
    const clave = `backfill|${jid}`;
    const reencolado = this.db
      .prepare("UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE natural_key = ? AND status <> 'running'")
      .run(now, clave);
    if (Number(reencolado.changes) === 0) this.enqueue("backfill_chat", clave, { chatJid: jid } satisfies BackfillPayloadShape, now);
  }

  /**
   * Chats cerrados sin cursor cuyo historial local es solo de mensajes propios (salientes), con su ancla propia: el
   * elemento propio más antiguo (id y segundos). Son el grupo B: nunca tuvieron ancla entrante, así que no se
   * recorrieron. Solo lectura.
   */
  ownAnchorCandidates(): OwnAnchorCandidate[] {
    const sinCursor = new Set(
      (this.db.prepare("SELECT jid FROM history_chats WHERE state = 'complete' AND oldest_key IS NULL").all() as Array<{ jid: string }>).map((r) => r.jid),
    );
    const porChat = new Map<string, { propios: number; entrantes: number; masAntiguo: { id: string; ms: number } | null }>();
    const filas = this.db
      .prepare("SELECT natural_key AS naturalKey, payload FROM history_queue WHERE kind IN ('message', 'media')")
      .all() as Array<{ naturalKey: string; payload: string }>;
    for (const fila of filas) {
      const jid = fila.naturalKey.split("|")[0] ?? "";
      if (!sinCursor.has(jid)) continue;
      const evento = (JSON.parse(fila.payload) as { event?: { direction?: string; providerMessageId?: string; occurredAt?: string } }).event ?? {};
      const acumulado = porChat.get(jid) ?? { propios: 0, entrantes: 0, masAntiguo: null };
      porChat.set(jid, acumulado);
      if (evento.direction !== "outbound") {
        acumulado.entrantes += 1;
        continue;
      }
      acumulado.propios += 1;
      const ms = Date.parse(evento.occurredAt ?? "");
      if (typeof evento.providerMessageId !== "string" || !Number.isFinite(ms) || ms <= 0) continue;
      if (acumulado.masAntiguo === null || ms < acumulado.masAntiguo.ms) acumulado.masAntiguo = { id: evento.providerMessageId, ms };
    }
    const candidatos: OwnAnchorCandidate[] = [];
    for (const [jid, datos] of porChat) {
      if (datos.entrantes > 0 || datos.propios === 0 || datos.masAntiguo === null) continue;
      candidatos.push({
        jid,
        keyJson: JSON.stringify({ remoteJid: jid, fromMe: true, id: datos.masAntiguo.id }),
        ts: Math.floor(datos.masAntiguo.ms / 1000),
      });
    }
    // Orden estable por id de chat (comparación por código, no por locale): los lotes no dependen del entorno.
    return candidatos.sort((a, b) => (a.jid < b.jid ? -1 : a.jid > b.jid ? 1 : 0));
  }

  /**
   * Reabre un chat del grupo B con su ancla propia: fija el cursor (solo si el chat sigue sin cursor), encola su
   * backfill y pasa a `pending`. Devuelve true si lo reabrió. No toca chats con cursor ni con backfill.
   */
  reopenOwnAnchored(jid: string, keyJson: string, ts: number, now: number): boolean {
    const chat = this.getChat(jid);
    if (!chat || chat.state !== "complete" || chat.oldestKey !== null || this.itemByKey(`backfill|${jid}`) !== null) return false;
    this.advanceCursor(jid, keyJson, ts);
    this.enqueue("backfill_chat", `backfill|${jid}`, { chatJid: jid } satisfies BackfillPayloadShape, now);
    this.setChatState(jid, "pending");
    return true;
  }

  /**
   * Reabre un chat para que se vuelva a importar: sus mensajes y medios ya hechos vuelven a pendiente
   * (la ingesta es idempotente por id de WhatsApp, así que no duplica), su elemento de backfill vuelve a
   * pendiente con el cursor original y el chat pasa a pendiente. No borra nada. Devuelve elementos reencolados.
   */
  reopenChat(jid: string, now: number): number {
    const backfillKey = `backfill|${jid}`;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const requeued = this.db
        .prepare(
          `UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL, fase = NULL
           WHERE status = 'done' AND kind IN ('message', 'media') AND natural_key LIKE '%|msg'
             AND json_extract(payload, '$.event.chatJid') = ?`,
        )
        .run(now, jid);
      this.db
        .prepare(
          "INSERT OR IGNORE INTO history_queue (kind, natural_key, payload, status, attempts, next_attempt_at, created_at) VALUES ('backfill_chat', ?, ?, 'pending', 0, ?, ?)",
        )
        .run(backfillKey, JSON.stringify({ chatJid: jid } satisfies BackfillPayloadShape), now, now);
      this.db
        .prepare(
          "UPDATE history_queue SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL WHERE natural_key = ? AND status <> 'running'",
        )
        .run(now, backfillKey);
      this.db.prepare("UPDATE history_chats SET state = 'pending', motivo = NULL, completo_backfill = 0 WHERE jid = ?").run(jid);
      this.db.exec("COMMIT");
      return Number(requeued.changes);
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  /* ---------------------------- chats ---------------------------- */

  /** Crea el chat si no existe; si llega un nombre nuevo, lo actualiza. */
  ensureChat(jid: string, kind: ChatKind, displayName: string | null, marca: number | null = null): void {
    // Nombre de chat de WhatsApp (rango 2) con su marca (DP2): gana la marca más reciente; con la misma marca, el texto
    // mayor. Un valor que no es nombre real no se guarda; sin nombre solo asegura la fila del chat.
    const nombre = displayName !== null && esNombreReal(displayName) ? displayName.trim() : null;
    // La marca solo acompaña a un nombre: sin nombre la fila no guarda marca. Sin marca conocida cuenta como 0 (heredado).
    const marcaNombre = nombre === null ? null : marca;
    this.db
      .prepare(
        `INSERT INTO history_chats (jid, kind, display_name, display_name_marca) VALUES (?, ?, ?, ?)
         ON CONFLICT(jid) DO UPDATE SET display_name = excluded.display_name, display_name_marca = excluded.display_name_marca
         WHERE excluded.display_name IS NOT NULL AND (
           COALESCE(excluded.display_name_marca, 0) > COALESCE(history_chats.display_name_marca, 0)
           OR (COALESCE(excluded.display_name_marca, 0) = COALESCE(history_chats.display_name_marca, 0)
               AND excluded.display_name > COALESCE(history_chats.display_name, ''))
         )`,
      )
      .run(jid, kind, nombre, marcaNombre);
  }

  /**
   * Guarda nombres por JID. La agenda sustituye a un pushName; un pushName nunca sustituye a la agenda.
   * Los valores que no son nombre (vacíos, handles, números; ver esNombreReal) se ignoran. Un valor de ese tipo
   * guardado antes por otra versión no bloquea el nombre real: se reemplaza.
   * La marca de cada entrada es la de su evento (DP2, unidad 2d); `now` (reloj de la tienda) solo fija updated_at.
   */
  upsertNames(entries: readonly ContactName[], now: number): void {
    // Regla de DP2 dentro de la sentencia (atómica): gana el rango mayor; con el mismo rango, la marca más reciente; con
    // la misma marca, el texto mayor (SQLite compara por bytes UTF-8, el orden de código). Un heredado sin rango cuenta 0.
    const stmt = this.db.prepare(
      `INSERT INTO history_names (jid, name, source, rango, marca, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(jid) DO UPDATE SET name = excluded.name, source = excluded.source, rango = excluded.rango,
         marca = excluded.marca, updated_at = excluded.updated_at
       WHERE excluded.rango > COALESCE(history_names.rango, 0)
         OR (excluded.rango = COALESCE(history_names.rango, 0) AND excluded.marca > COALESCE(history_names.marca, 0))
         OR (excluded.rango = COALESCE(history_names.rango, 0) AND excluded.marca = COALESCE(history_names.marca, 0)
             AND excluded.name > history_names.name)`,
    );
    const actual = this.db.prepare("SELECT name FROM history_names WHERE jid = ?");
    const borrar = this.db.prepare("DELETE FROM history_names WHERE jid = ?");
    for (const entry of entries) {
      const name = entry.name.trim();
      if (!esNombreReal(name)) continue;
      const previo = actual.get(entry.jid) as Row | undefined;
      if (previo && !esNombreReal(String(previo.name))) borrar.run(entry.jid);
      stmt.run(entry.jid, name, entry.source, RANGO_POR_FUENTE[entry.source], entry.marca, now);
    }
  }

  /**
   * Nombre guardado del JID, con su rango y su marca (un heredado sin rango cuenta 0). Un valor que no es nombre
   * (ver esNombreReal) se trata como ausente.
   */
  getName(jid: string): { name: string; source: ContactNameSource; rango: number; marca: number } | null {
    const row = this.db.prepare("SELECT name, source, rango, marca FROM history_names WHERE jid = ?").get(jid) as Row | undefined;
    if (!row || !esNombreReal(String(row.name))) return null;
    return {
      name: String(row.name),
      source: row.source as ContactNameSource,
      rango: row.rango === null || row.rango === undefined ? 0 : Number(row.rango),
      marca: row.marca === null || row.marca === undefined ? 0 : Number(row.marca),
    };
  }

  getChat(jid: string): ChatRow | null {
    const row = this.db.prepare("SELECT * FROM history_chats WHERE jid = ?").get(jid) as Row | undefined;
    return row ? toChat(row) : null;
  }

  /** Todos los chats (recuperación tras apagón: cruza las anclas del gateway con las de la base). */
  allChats(): ChatRow[] {
    return (this.db.prepare("SELECT * FROM history_chats ORDER BY jid").all() as Row[]).map(toChat);
  }

  /**
   * Ancla superior del apagón: el mensaje recibido más antiguo del chat desde la última reconexión (recuperacion.ts). Solo
   * baja: un mensaje más antiguo que la ancla actual la sustituye. Devuelve true si la ancla cambió.
   */
  observarAnclaSuperior(jid: string, keyJson: string, ts: number): boolean {
    const result = this.db
      .prepare(
        `UPDATE history_chats SET ancla_superior_key = ?, ancla_superior_ts = ?
         WHERE jid = ? AND (ancla_superior_ts IS NULL OR ? < ancla_superior_ts)`,
      )
      .run(keyJson, ts, jid, ts);
    return Number(result.changes) > 0;
  }

  /** Borra las anclas superiores de todos los chats: al armar una recuperación, solo cuentan los mensajes desde ese momento. */
  limpiarAnclasSuperiores(): void {
    this.db.prepare("UPDATE history_chats SET ancla_superior_key = NULL, ancla_superior_ts = NULL").run();
  }

  chatsInState(state: ChatState): ChatRow[] {
    const rows = this.db.prepare("SELECT * FROM history_chats WHERE state = ? ORDER BY jid").all(state) as Row[];
    return rows.map(toChat);
  }

  /** Guarda el timestamp del mensaje más reciente del chat. Solo sube: un mensaje antiguo no lo baja. */
  advanceNewest(jid: string, ts: number): void {
    this.db
      .prepare(
        `UPDATE history_chats
         SET newest_ts = CASE WHEN newest_ts IS NULL OR ? > newest_ts THEN ? ELSE newest_ts END
         WHERE jid = ?`,
      )
      .run(ts, ts, jid);
  }

  /**
   * Mueve el cursor de recorrido (D3): la ancla recibida (entrante) sustituye a la propia, y la propia nunca sustituye a una
   * recibida. Entre dos del mismo tipo, gana la más antigua (I-C2). Sin cursor, lo fija.
   */
  advanceCursor(jid: string, keyJson: string, ts: number): void {
    const actual = this.getChat(jid);
    if (actual === null) return;
    let mueve = true;
    if (actual.oldestKey !== null && actual.oldestTs !== null) {
      const propia = esClavePropia(keyJson);
      const actualPropia = esClavePropia(actual.oldestKey);
      mueve = propia === actualPropia ? ts < actual.oldestTs : !propia;
    }
    if (!mueve) return;
    this.db.prepare("UPDATE history_chats SET oldest_key = ?, oldest_ts = ? WHERE jid = ?").run(keyJson, ts, jid);
  }

  /**
   * Guarda la actividad del chat según WhatsApp (segundos, R5). Solo toca chats que ya tienen fila: el backfill crea las
   * filas. Un chat sin fila no tiene historial que verificar, así que no pierde nada relevante.
   */
  setWaConversationTs(jid: string, ts: number | null): void {
    this.db.prepare("UPDATE history_chats SET wa_conversation_ts = ? WHERE jid = ?").run(ts, jid);
  }

  /** Guarda el motivo de no verificable de la regla de huecos (R5). Null si el chat se verifica o no aplica. */
  setHuecosNoVerificables(jid: string, motivo: string | null): void {
    this.db.prepare("UPDATE history_chats SET huecos_no_verificables = ? WHERE jid = ?").run(motivo, jid);
  }

  /**
   * Cambia el estado del chat con su motivo (§2.1). Sin motivo, el anterior se borra: un estado no arrastra el de antes.
   * Lo llama el backfill: fija también si su historial antiguo está completo (completo_backfill, D116).
   */
  setChatState(jid: string, state: ChatState, motivo: string | null = null): void {
    this.db
      .prepare("UPDATE history_chats SET state = ?, motivo = ?, completo_backfill = ? WHERE jid = ?")
      .run(state, motivo, state === "complete" ? 1 : 0, jid);
  }

  /**
   * Cambia el estado del chat por la recuperación tras un apagón (D116): solo el estado del tramo reciente. No toca
   * completo_backfill: un chat no pasa a complete por cerrar el tramo reciente si su backfill antiguo no lo estaba.
   */
  setEstadoRecuperacion(jid: string, state: ChatState, motivo: string | null): void {
    this.db.prepare("UPDATE history_chats SET state = ?, motivo = ? WHERE jid = ?").run(state, motivo, jid);
  }

  addChatImported(jid: string, count: number): void {
    this.db.prepare("UPDATE history_chats SET messages_imported = messages_imported + ? WHERE jid = ?").run(count, jid);
  }

  /**
   * Tras un reintento manual: los chats parciales cuyo backfill volvió a pendiente pasan a pendiente.
   * Los que se detuvieron por límite de profundidad (item done) no se tocan.
   */
  reopenPartialChats(): number {
    const result = this.db
      .prepare(
        `UPDATE history_chats SET state = 'pending', motivo = NULL, completo_backfill = 0
         WHERE state = 'partial' AND jid IN (
           SELECT json_extract(payload, '$.chatJid') FROM history_queue
           WHERE kind = 'backfill_chat' AND status = 'pending'
         )`,
      )
      .run();
    return Number(result.changes);
  }

  /** true si el almacén no tiene ni chats ni elementos en cola (base recién creada o borrada). */
  isEmpty(): boolean {
    const chats = this.db.prepare("SELECT 1 AS x FROM history_chats LIMIT 1").get();
    if (chats) return false;
    return this.db.prepare("SELECT 1 AS x FROM history_queue LIMIT 1").get() === undefined;
  }

  chatCounts(): ChatCounts {
    const rows = this.db.prepare("SELECT state, COUNT(*) AS n FROM history_chats GROUP BY state").all() as Row[];
    const counts: ChatCounts = { total: 0, complete: 0, importing: 0, pending: 0, partial: 0, pendienteDeRed: 0 };
    for (const row of rows) {
      const n = Number(row.n);
      counts.total += n;
      if (row.state === "complete") counts.complete = n;
      else if (row.state === "importing") counts.importing = n;
      else if (row.state === "pending") counts.pending = n;
      else if (row.state === "partial") counts.partial = n;
      else if (row.state === "pendiente_de_red") counts.pendienteDeRed = n;
    }
    return counts;
  }

  /* ---------------------------- meta ---------------------------- */

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM history_meta WHERE key = ?").get(key) as Row | undefined;
    return row ? String(row.value) : null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .prepare("INSERT INTO history_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  /** Contador persistente genérico. Los de importación y medios se leen de la cola con counter (I-F6). */
  increment(key: string, by = 1): void {
    this.db
      .prepare(
        "INSERT INTO history_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + excluded.value AS TEXT)",
      )
      .run(key, String(by));
  }

  /**
   * Valor de un contador. messages_imported, media_uploaded y media_unavailable son COUNT sobre el estado de la cola
   * (I-F6): reprocesar o reencolar un elemento no los duplica. El resto, el contador persistente de `increment`.
   */
  counter(key: string): number {
    const derivado = this.contadorDeCola(key);
    if (derivado !== null) return derivado;
    const value = this.getMeta(key);
    return value === null ? 0 : Number(value);
  }

  private contadorDeCola(key: string): number | null {
    switch (key) {
      case "messages_imported":
        return this.contar("kind IN ('message', 'media') AND status = 'done'");
      case "media_uploaded":
        return this.contar(
          "kind = 'media' AND status = 'done' AND json_extract(fase, '$.estado') = 'disponible' AND json_extract(fase, '$.subida') = 1",
        );
      case "media_unavailable":
        return this.contar("kind = 'media' AND status = 'done' AND json_extract(fase, '$.estado') = 'no_disponible'");
      default:
        return null;
    }
  }

  private contar(where: string): number {
    const row = this.db.prepare(`SELECT COUNT(*) AS n FROM history_queue WHERE ${where}`).get() as Row;
    return Number(row.n);
  }
}
