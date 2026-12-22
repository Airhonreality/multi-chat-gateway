import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { cerrarLoteHistorial, ingestHistoryEvent } from "@agency/core";
import { openDatabase, type PgliteDbClient } from "../src/connection";
import { crearUnidadDeTrabajo } from "../src/live-container";
import { migrateDatabase } from "../src/migrate";
import { createRepositories } from "../src/repositories";
import { type ConversationFixture, createConversation } from "./helpers";

/*
 * Medición de carga del historial. No forma parte de la suite normal: solo corre con MCG_PRUEBA_CARGA=1.
 *
 * Ingiere N mensajes de un chat con la misma secuencia que la ruta /api/gateway/events: cada evento se ingiere en su
 * propia transacción y, por cada lote de LOTE eventos, se cierra el lote (cerrarLoteHistorial). Registra tiempo de
 * ingesta, tiempo de cierre y RSS (muestreado cada 100 ms y pico del proceso).
 *
 * Variables: MCG_CARGA_ORDEN=desc|asc (desc = historial hacia atrás, el más reciente llega primero), MCG_CARGA_N,
 * MCG_CARGA_LOTE (50), MCG_CARGA_ETIQUETA (antes|despues), MCG_CARGA_SALIDA (ruta del JSON de medida), MCG_CARGA_DIR
 * (carpeta de bases de prueba), MCG_CARGA_MEMORIA=1 (base en memoria, sin I/O de disco), MCG_CARGA_VACUUM_CADA=n (VACUUM
 * de messages cada n cierres; 0 = nunca). Por defecto, la base de cada ejecución es una copia (cp -a) de una plantilla
 * migrada: nunca se toca una base viva ni la de B.
 */

const RAIZ = process.env.MCG_CARGA_DIR ?? join(homedir(), ".cache/mcg-work/impl-memoria/bases");
const T0 = new Date("2026-12-20T10:00:00Z");
const MB = 1024 * 1024;
const VACUUM_CADA = Number(process.env.MCG_CARGA_VACUUM_CADA ?? 0);

function evento(f: ConversationFixture, k: number, orden: "desc" | "asc"): HistoryEventV2 {
  const ms = orden === "desc" ? T0.getTime() - k * 1000 : T0.getTime() + k * 1000;
  return {
    schemaVersion: 2,
    organizationId: f.orgId,
    channelId: f.channelId,
    provider: "baileys-gateway",
    providerMessageId: `CARGA-${k}`,
    chatJid: f.externalId,
    chatKind: "individual",
    chatDisplayName: null,
    direction: "inbound",
    senderJid: null,
    senderDisplayName: null,
    occurredAt: new Date(ms).toISOString(),
    quotedProviderMessageId: null,
    editedAt: null,
    deletedAt: null,
    content: { type: "text", text: `mensaje ${k}` },
    origin: "history",
  };
}

function depsDe(c: PgliteDbClient) {
  const ids = { next: () => randomUUID() };
  const repos = createRepositories(c.db, ids);
  return {
    conversations: repos.conversations,
    messages: repos.messages,
    contacts: repos.contacts,
    uow: crearUnidadDeTrabajo(c, ids),
    clock: { now: () => T0 },
    ids,
  };
}

/** Plantilla migrada con una conversación de prueba. Se crea una vez y cada ejecución la copia. */
async function plantilla(): Promise<ConversationFixture> {
  const dir = join(RAIZ, "plantilla");
  const json = join(RAIZ, "plantilla.json");
  if (existsSync(join(dir, "PG_VERSION")) && existsSync(json)) {
    return JSON.parse(await readFile(json, "utf8")) as ConversationFixture;
  }
  await rm(dir, { recursive: true, force: true });
  await mkdir(RAIZ, { recursive: true });
  const client = await openDatabase(dir);
  try {
    await migrateDatabase(client);
    const fixture = await createConversation(client);
    await writeFile(json, JSON.stringify(fixture));
    return fixture;
  } finally {
    await client.close();
  }
}

async function verificar(client: PgliteDbClient, conversationId: string) {
  const q = await client.pg.query<{
    total: number;
    distintos: number;
    minseq: number;
    maxseq: number;
    inversiones: number;
    ultimo_ok: boolean;
  }>(
    `select
       (select count(*)::int from messages where conversation_id = $1) as total,
       (select count(distinct seq)::int from messages where conversation_id = $1) as distintos,
       (select min(seq)::int from messages where conversation_id = $1) as minseq,
       (select max(seq)::int from messages where conversation_id = $1) as maxseq,
       (select count(*)::int from (
          select occurred_at, lag(occurred_at) over (order by seq) as previo from messages where conversation_id = $1
        ) x where x.previo > x.occurred_at) as inversiones,
       ((select last_message_at from conversations where id = $1) = (select max(occurred_at) from messages where conversation_id = $1)) as ultimo_ok`,
    [conversationId],
  );
  return q.rows[0]!;
}

const activa = process.env.MCG_PRUEBA_CARGA === "1";

describe.skipIf(!activa)("carga del historial (medición, no es prueba de regresión)", () => {
  it("ingiere N mensajes de un chat por lotes y registra tiempo y RSS", async () => {
    const orden = (process.env.MCG_CARGA_ORDEN ?? "desc") as "desc" | "asc";
    const n = Number(process.env.MCG_CARGA_N ?? 10_000);
    const lote = Number(process.env.MCG_CARGA_LOTE ?? 50);
    const etiqueta = process.env.MCG_CARGA_ETIQUETA ?? "sin-etiqueta";
    const salida = process.env.MCG_CARGA_SALIDA ?? join(RAIZ, `medida-${etiqueta}-${orden}-${n}.json`);

    // MCG_CARGA_MEMORIA=1: base en memoria (sin I/O de disco), migrada y con la conversación creada en cada ejecución.
    // Sin la variable: copia en disco (cp -a) de la plantilla migrada.
    const enMemoria = process.env.MCG_CARGA_MEMORIA === "1";
    let dir: string | null = null;
    let client: PgliteDbClient;
    let fixture: ConversationFixture;
    if (enMemoria) {
      client = await openDatabase();
      await migrateDatabase(client);
      fixture = await createConversation(client);
    } else {
      fixture = await plantilla();
      dir = join(RAIZ, `run-${etiqueta}-${orden}-${n}-${randomUUID().slice(0, 8)}`);
      await cp(join(RAIZ, "plantilla"), dir, { recursive: true });
      client = await openDatabase(dir);
    }
    const deps = depsDe(client);

    const rssInicioMb = process.memoryUsage().rss / MB;
    // Pico de RSS muestreado dentro del bucle (cada 10 eventos). No se usa un temporizador: PGlite avanza con
    // microtareas y el temporizador no llega a dispararse durante la ingesta.
    let picoBytes = process.memoryUsage().rss;

    const checkpoints: Array<{ n: number; ms: number; rssMb: number; heapMb: number; externalMb: number; arrayBuffersMb: number }> = [];
    let ingestaMs = 0;
    let cierreMs = 0;
    let fallidosCierre = 0;
    const t0 = performance.now();
    for (let inicio = 0; inicio < n; inicio += lote) {
      const fin = Math.min(n, inicio + lote);
      const ti = performance.now();
      for (let k = inicio; k < fin; k++) {
        const r = await ingestHistoryEvent(
          { organizationId: fixture.orgId, channelId: fixture.channelId, signatureVerified: true, event: evento(fixture, k, orden) },
          deps,
        );
        if (!r.ok) throw new Error(`ingesta ${k}: ${r.error.code}`);
        if (k % 10 === 0) {
          const rr = process.memoryUsage().rss;
          if (rr > picoBytes) picoBytes = rr;
        }
      }
      const tc = performance.now();
      ingestaMs += tc - ti;
      const c = await cerrarLoteHistorial({ organizationId: fixture.orgId, conversationIds: [fixture.conversationId] }, deps);
      if (!c.ok) throw new Error("cierre de lote no ok");
      fallidosCierre += c.value.fallidos;
      cierreMs += performance.now() - tc;
      // Opción de medición: VACUUM cada MCG_CARGA_VACUUM_CADA cierres (0 = nunca). Mide si el mantenimiento acota la memoria.
      if (VACUUM_CADA > 0 && (inicio / lote + 1) % VACUUM_CADA === 0) await client.pg.exec("VACUUM messages");
      if (fin % 1000 === 0 || fin === n) {
        const mu = process.memoryUsage();
        checkpoints.push({
          n: fin,
          ms: Math.round(performance.now() - t0),
          rssMb: Math.round(mu.rss / MB),
          heapMb: Math.round(mu.heapUsed / MB),
          externalMb: Math.round(mu.external / MB),
          arrayBuffersMb: Math.round(mu.arrayBuffers / MB),
        });
      }
    }
    const totalMs = performance.now() - t0;
    const v = await verificar(client, fixture.conversationId);
    // Tamaño de la tabla y tuplas muertas al final: si el heap de WASM crece con las versiones muertas, aparecen aquí.
    const tam = await client.pg.query<{ bytes: number; muertas: number | null }>(
      `select pg_total_relation_size('messages')::bigint as bytes,
              (select n_dead_tup::bigint from pg_stat_user_tables where relname = 'messages') as muertas`,
    );
    const tablaMb = Math.round(Number(tam.rows[0]!.bytes) / MB);
    const muertas = tam.rows[0]!.muertas === null ? null : Number(tam.rows[0]!.muertas);
    const maxRssProcesoMb = process.resourceUsage().maxRSS / 1024;

    const resultado = {
      etiqueta,
      orden,
      n,
      lote,
      ingestaMs: Math.round(ingestaMs),
      cierreMs: Math.round(cierreMs),
      totalMs: Math.round(totalMs),
      rssInicioMb: Math.round(rssInicioMb),
      rssPicoMuestreadoMb: Math.round(picoBytes / MB),
      rssMaxProcesoMb: Math.round(maxRssProcesoMb),
      fallidosCierre,
      checkpoints,
      verificacion: v,
      tablaMensajesMb: tablaMb,
      tuplasMuertas: muertas,
    };
    await writeFile(salida, JSON.stringify(resultado, null, 2));
    await client.close();
    if (dir) await rm(dir, { recursive: true, force: true });

    expect(v.total).toBe(n);
    expect(v.distintos).toBe(n);
    expect(v.minseq).toBe(1);
    expect(v.maxseq).toBe(n);
    expect(v.inversiones).toBe(0);
    expect(v.ultimo_ok).toBe(true);
    expect(fallidosCierre).toBe(0);
  }, 4 * 60 * 60 * 1000);
});
