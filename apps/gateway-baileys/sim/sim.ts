/**
 * Simulador end-to-end del historial (docs/08 §13.6). Ejecuta el flujo real:
 *   HistoryService (cola SQLite real) → CoreClient (HMAC real) → web en vivo (Next, Postgres real)
 *   → almacenamiento de medios fs. Solo el socket de WhatsApp es simulado.
 *
 *   seed: crea canal + gateway + secreto cifrado en la base. Escribe sim/.seed.json.
 *   run:  importa un historial sintético (500 mensajes, 2 chats, medios repetidos, revocación y
 *         edición), verifica la base y el disco, y reimporta para comprobar que no duplica.
 *
 * Requiere: Postgres de docker-compose, web en vivo (APP_URL) con MEDIA_STORAGE=fs y el mismo
 * MEDIA_DIR/MEDIA_HMAC_SECRET que el servidor. Variables leídas de .env.local de la raíz.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import * as dbNamespace from "@agency/db";
import type { LiveContainer } from "@agency/db";

// packages/db no declara "type": "module": desde un paquete ESM el módulo llega como CommonJS, así
// que sus exportaciones están bajo `default`. Esta resolución funciona en ambos casos.
const dbExports = ((dbNamespace as unknown as { default?: typeof dbNamespace }).default ?? dbNamespace) as typeof dbNamespace;
const { createLiveContainer, parseMasterKey } = dbExports;

// Mismos valores que exporta packages/db/src/connection.ts. Se copian porque, al venir de un paquete
// CommonJS con `export *`, Node no expone esas constantes por ESM (ver docs de packages/db).
const TENANT_ROLE = "app_user";
const TENANT_SETTING = "app.organization_id";
import { sql } from "drizzle-orm";
import type { WAMessage } from "@whiskeysockets/baileys";
import { HistoryService } from "../src/history/service";
import { HistoryStore } from "../src/history/store";
import { createFetchUploader } from "../src/history/media";
import { CoreClient } from "../src/protocol";
import { loadHistoryConfig } from "../src/config";

const SEED_FILE = path.join(import.meta.dirname, ".seed.json");
const APP_URL = process.env.SIM_APP_URL ?? "http://localhost:3100";
const MEDIA_DIR = process.env.SIM_MEDIA_DIR ?? "/tmp/sim-media";
const TOTAL = 500;
const INDIVIDUAL = "34600000001@s.whatsapp.net";
const GROUP = "120363000000000001@g.us";

type Seed = { gatewayId: string; secret: string; organizationId: string; channelId: string };

/* ----------------------------- datos sintéticos ----------------------------- */

/** Cinco imágenes distintas: 50 imágenes reenviadas deben producir solo 5 objetos (dedupe sha256). */
const IMAGE_BYTES = Array.from({ length: 5 }, (_, i) => Buffer.from(`imagen-sintetica-${i}-`.repeat(400)));
const mediaByMessage = new Map<string, Buffer>();

function makeMessages(): WAMessage[] {
  const out: WAMessage[] = [];
  const base = Math.floor(Date.parse("2026-01-01T00:00:00Z") / 1000);
  for (let i = 0; i < TOTAL; i++) {
    const isGroup = i % 3 === 0;
    const remoteJid = isGroup ? GROUP : INDIVIDUAL;
    const fromMe = i % 4 === 0;
    const id = `SIM${String(i).padStart(4, "0")}`;
    const key: Record<string, unknown> = { remoteJid, id, fromMe };
    if (isGroup && !fromMe) key.participant = "34600000099@s.whatsapp.net";
    const ts = base + i * 60;
    const kind = i % 10;
    let message: Record<string, unknown>;
    if (kind <= 5) {
      message = { conversation: `Texto ${i}` };
    } else if (kind === 6) {
      // Imágenes cada 10 mensajes: el índice debe variar con ellas (i % 5 valdría siempre 1).
      const bytes = IMAGE_BYTES[Math.floor(i / 10) % IMAGE_BYTES.length]!;
      mediaByMessage.set(id, bytes);
      message = { imageMessage: { mimetype: "image/jpeg", caption: `Foto ${i}`, fileLength: bytes.length } };
    } else if (kind === 7) {
      const bytes = Buffer.from(`audio-${i}-`.repeat(300));
      mediaByMessage.set(id, bytes);
      message = { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true, seconds: 4, fileLength: bytes.length } };
    } else if (kind === 8) {
      const bytes = Buffer.from(`documento-${i}-`.repeat(500));
      mediaByMessage.set(id, bytes);
      message = { documentMessage: { mimetype: "application/pdf", fileName: `doc-${i}.pdf`, fileLength: bytes.length } };
    } else {
      message = { locationMessage: { degreesLatitude: 4.6 + i / 1000, degreesLongitude: -74.0, name: `Lugar ${i}` } };
    }
    out.push({ key, message, messageTimestamp: ts, pushName: fromMe ? undefined : `Cliente ${i % 7}` } as unknown as WAMessage);
  }
  // Revocación del mensaje 10 y edición del mensaje 11 (ambos entrantes en el chat individual o grupo).
  // WhatsApp envía la revocación en el mismo chat que el mensaje que revoca (SIM0010 es individual).
  out.push({
    key: { remoteJid: INDIVIDUAL, id: "SIMREVOKE", fromMe: false },
    message: { protocolMessage: { type: 0, key: { remoteJid: INDIVIDUAL, id: "SIM0010", fromMe: false } } },
    messageTimestamp: base + 99999,
  } as unknown as WAMessage);
  out.push({
    key: { remoteJid: INDIVIDUAL, id: "SIMEDIT", fromMe: true },
    message: {
      protocolMessage: {
        type: 14,
        key: { remoteJid: INDIVIDUAL, id: "SIM0011", fromMe: false },
        editedMessage: { conversation: "Texto editado" },
      },
    },
    messageTimestamp: base + 99998,
  } as unknown as WAMessage);
  return out;
}

/**
 * Red simulada: el socket no existe. Los medios salen del mapa sintético. Al pedir historial bajo
 * demanda, WhatsApp responde con un lote de tipo ON_DEMAND; el simulador responde vacío (no hay más
 * historial), que es lo que hace que el chat quede completo.
 */
function createFakeNet(getService: () => HistoryService | null) {
  return {
    isConnected: true,
    async fetchOlder(_key: unknown, _ts: number, _count: number): Promise<string> {
      const sessionId = `sim-on-demand-${randomUUID()}`;
      setTimeout(() => {
        getService()?.captureSync({ syncType: 6, isLatest: true, chats: [], messages: [], peerDataRequestSessionId: sessionId });
      }, 20);
      return sessionId;
    },
    async downloadMedia(message: WAMessage): Promise<Buffer> {
      const bytes = mediaByMessage.get(message.key.id ?? "");
      if (!bytes) throw new Error("sin medio sintético");
      return bytes;
    },
    async requestPlaceholderResend(): Promise<void> {
      return;
    },
  };
}

/* ------------------------------- utilidades -------------------------------- */

function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Falta ${name} (ver .env.local)`);
  return v;
}

async function openContainer(): Promise<LiveContainer> {
  return createLiveContainer({
    databaseUrl: requireEnv("DATABASE_URL"),
    masterKey: parseMasterKey(requireEnv("ENCRYPTION_MASTER_KEY")),
  });
}

/** Consulta dentro del contexto de una organización (RLS), igual que withTenant. */
async function tenantQuery<T>(c: LiveContainer, orgId: string, fn: (tx: any) => Promise<T>): Promise<T> {
  return c.client.db.transaction(async (tx: any) => {
    await tx.execute(sql`select set_config(${TENANT_SETTING}, ${orgId}, true)`);
    await tx.execute(sql.raw(`set local role ${TENANT_ROLE}`));
    return fn(tx);
  }) as Promise<T>;
}

function check(label: string, ok: boolean, detail = ""): void {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  (${detail})` : ""}`);
  if (!ok) process.exitCode = 1;
}

/* --------------------------------- seed ------------------------------------ */

async function seed(): Promise<void> {
  const c = await openContainer();
  const owner = await c.instance.ownerContext();
  if (!owner) throw new Error("No hay owner. Abre la web en vivo una vez (GET /) para completar el setup.");
  const gatewayId = randomUUID();
  const secret = randomBytes(32).toString("base64url");
  const secretName = `gateway.${gatewayId}.shared_secret`;
  if (!c.secretsAdmin) throw new Error("secretsAdmin no disponible (se necesita masterKey)");
  await c.secretsAdmin.put({ organizationId: owner.organizationId, name: secretName }, secret, { membershipId: owner.membershipId });
  const { channelId } = await c.gateways.createBaileysGateway({
    organizationId: owner.organizationId,
    membershipId: owner.membershipId,
    gatewayId,
    displayName: "Simulador historial",
    capabilities: { history: true },
    secretName,
  });
  const seedData: Seed = { gatewayId, secret, organizationId: owner.organizationId, channelId };
  writeFileSync(SEED_FILE, JSON.stringify(seedData, null, 2), { mode: 0o600 });
  console.log(`seed OK: gateway=${gatewayId} channel=${channelId} (secreto en ${path.basename(SEED_FILE)}, 0600)`);
  await c.client.close();
}

/* ---------------------------------- run ------------------------------------ */

async function importHistory(core: CoreClient, seedData: Seed, label: string): Promise<void> {
  const dir = mkdtempSync(path.join(tmpdir(), "sim-queue-"));
  const store = new HistoryStore(path.join(dir, "history.sqlite"));
  let service: HistoryService | null = null;
  service = new HistoryService({
    store,
    core,
    net: createFakeNet(() => service),
    uploader: createFetchUploader(),
    config: { ...loadHistoryConfig(), maxMessagesPerChat: 0 },
    organizationId: seedData.organizationId,
    channelId: seedData.channelId,
    logger: { warn: console.warn, info: () => undefined, error: console.error, debug: () => undefined } as any,
    syncIdleMs: 50,
  });
  const started = Date.now();
  const svc = service;
  svc.captureSync({ syncType: 0, isLatest: true, chats: [], messages: makeMessages(), peerDataRequestSessionId: null });
  svc.start();
  for (let round = 0; round < 500; round++) {
    await svc.drain();
    const p = svc.progress();
    if (p.queuePending === 0) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  svc.stop();
  const p = svc.progress();
  console.log(`${label}: ${Date.now() - started} ms, estado=${p.state}, pendientes=${p.queuePending}, muertos=${p.queueDead}`);
  store.close();
}

async function run(): Promise<void> {
  if (!existsSync(SEED_FILE)) throw new Error("Ejecuta antes `pnpm sim:seed`");
  const seedData = JSON.parse(readFileSync(SEED_FILE, "utf8")) as Seed;
  const core = new CoreClient(APP_URL, seedData.gatewayId, seedData.secret);
  const c = await openContainer();
  const org = seedData.organizationId;

  await importHistory(core, seedData, "importación 1");

  const counts = await tenantQuery(c, org, async (tx) => {
    const [msgs] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId}`);
    const [hist] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId} and origin = 'history'`);
    const [out] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId} and direction = 'outbound'`);
    const [convs] = await tx.execute(sql`select count(*)::int as n from conversations where channel_id = ${seedData.channelId}`);
    const [unread] = await tx.execute(sql`select coalesce(sum(unread_count),0)::int as n from conversations where channel_id = ${seedData.channelId}`);
    const [media] = await tx.execute(sql`select count(*)::int as n from media_objects where organization_id = ${org}`);
    const [deleted] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId} and deleted_at is not null`);
    const [edited] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId} and edited_at is not null`);
    const [ai] = await tx.execute(sql`select count(*)::int as n from ai_runs where organization_id = ${org}`);
    const [outbox] = await tx.execute(sql`select count(*)::int as n from outbox where organization_id = ${org}`);
    return { msgs, hist, out, convs, unread, media, deleted, edited, ai, outbox };
  });
  const n = (r: any) => Number(r.n);

  console.log("\n--- verificación importación 1 ---");
  check("dos conversaciones (chat individual y grupo)", n(counts.convs) === 2, `convs=${n(counts.convs)}`);
  check("500 mensajes únicos importados (sin duplicar revocación ni edición)", n(counts.msgs) === TOTAL, `msgs=${n(counts.msgs)}`);
  check("todos los mensajes con origen history", n(counts.hist) === TOTAL, `hist=${n(counts.hist)}`);
  check("salientes presentes (fromMe)", n(counts.out) > 0, `outbound=${n(counts.out)}`);
  check("revocación aplicada (deleted_at en 1 mensaje)", n(counts.deleted) === 1, `deleted=${n(counts.deleted)}`);
  check("edición aplicada (edited_at en 1 mensaje)", n(counts.edited) === 1, `edited=${n(counts.edited)}`);
  // 5 imágenes distintas (reenviadas 10 veces cada una), 50 audios únicos y 50 documentos únicos.
  check("medios deduplicados por sha256: 5 imágenes + 50 audios + 50 documentos = 105 objetos", n(counts.media) === 105, `media_objects=${n(counts.media)}`);
  check("no leídos a cero tras historial", n(counts.unread) === 0, `unread=${n(counts.unread)}`);
  check("cero ejecuciones de IA disparadas por historial", n(counts.ai) === 0, `ai_runs=${n(counts.ai)}`);
  check("cero entradas de outbox (sin envíos)", n(counts.outbox) === 0, `outbox=${n(counts.outbox)}`);

  const files = (await import("node:fs")).readdirSync(path.join(MEDIA_DIR, "media", org), { recursive: true } as any);
  const stored = files.filter((f: any) => typeof f === "string" && /[0-9a-f]{64}$/.test(f)).length;
  check("objetos de medios escritos en disco = media_objects", stored === n(counts.media), `disco=${stored} base=${n(counts.media)}`);

  console.log("\n--- reimportación (idempotencia) ---");
  await importHistory(core, seedData, "importación 2");
  const again = await tenantQuery(c, org, async (tx) => {
    const [msgs] = await tx.execute(sql`select count(*)::int as n from messages where channel_id = ${seedData.channelId}`);
    const [media] = await tx.execute(sql`select count(*)::int as n from media_objects where organization_id = ${org}`);
    return { msgs, media };
  });
  check("reimportar no duplica mensajes", n(again.msgs) === TOTAL, `msgs=${n(again.msgs)}`);
  check("reimportar no duplica medios", n(again.media) === n(counts.media), `media_objects=${n(again.media)}`);

  await c.client.close();
  console.log(process.exitCode ? "\nRESULTADO: FALLÓ" : "\nRESULTADO: OK");
}

const mode = process.argv[2];
(mode === "seed" ? seed() : mode === "run" ? run() : Promise.reject(new Error("uso: sim.ts seed|run")))
  .catch((error) => {
    console.error("ERROR:", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
