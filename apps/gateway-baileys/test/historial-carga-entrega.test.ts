import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type { WAMessage } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { channelIdentityId, cerrarLoteHistorial, ingestHistoryEvent } from "@agency/core";
import {
  channels,
  contactIdentities,
  contacts,
  conversations,
  createRepositories,
  crearUnidadDeTrabajo,
  type DbClient,
  migrateDatabase,
  openDatabase,
  organizations,
} from "@agency/db";
import { BASE_SEGUNDOS_PRUEBA, CHANNEL, CONTACT, ORG, makeHarness, syncBatch, waMessage } from "./helpers";
import { HistoryStore } from "../src/history/store";

/*
 * Medición de la entrega ordenada (D142). Sólo corre con MCG_PRUEBA_CARGA=1.
 *
 *   MCG_CARGA_N       mensajes del chat (por defecto 10.000)
 *   MCG_CARGA_ORDEN   desc: páginas hacia atrás de Baileys (50 por página, la más reciente primero)
 *                     asc:  un lote de sincronización con los mensajes en orden ascendente
 *   MCG_CARGA_DIR     directorio del history.sqlite del gateway (fuera de /tmp)
 *   MCG_CARGA_SALIDA  fichero JSON con las cifras
 *   MCG_CARGA_TOPE    tope por chat de la etapa (1 = orden de llegada, es la línea base "antes")
 *
 * Mide dos cosas: el gateway (tiempo, RSS máximo, filas de etapa, tamaño de su base) y la parte de la web que es la ingesta
 * del núcleo sobre PGlite en memoria, con los mismos eventos y en el mismo orden que el gateway entregó, en lotes de 100
 * con cierre por lote. La ruta de Next no se arranca: esta parte es el mismo camino de núcleo y base que usa la ruta.
 */

const ACTIVA = process.env.MCG_PRUEBA_CARGA === "1";
const N = Number(process.env.MCG_CARGA_N ?? 10_000);
const ORDEN = process.env.MCG_CARGA_ORDEN ?? "desc";
const SALIDA = process.env.MCG_CARGA_SALIDA ?? "";
const DIR = process.env.MCG_CARGA_DIR ?? "";
/** Tope por chat de la etapa. 1 = cada mensaje se entrega al llegar (orden de llegada, como antes de D142). */
const TOPE = Number(process.env.MCG_CARGA_TOPE ?? 200_000);
const T0 = new Date("2026-12-20T10:00:00Z");
const PAGINA = 50;
const MB = 1024 * 1024;

const mb = (bytes: number) => Math.round((bytes / MB) * 10) / 10;

function entrante(id: string, k: number): WAMessage {
  return waMessage({ id, seconds: BASE_SEGUNDOS_PRUEBA + k, message: { conversation: "hola" } });
}

function paginasDescendentes(total: number): WAMessage[][] {
  const paginas: WAMessage[][] = [];
  for (let hasta = total; hasta >= 1; hasta -= PAGINA) {
    const desde = Math.max(1, hasta - PAGINA + 1);
    const pagina: WAMessage[] = [];
    for (let k = hasta; k >= desde; k -= 1) pagina.push(entrante(`M${k}`, k));
    paginas.push(pagina);
  }
  return paginas;
}

/** Inversiones de una secuencia de números: pares consecutivos que bajan. 0 = ascendente. */
function inversiones(numeros: number[]): number {
  let n = 0;
  for (let i = 1; i < numeros.length; i += 1) if (numeros[i]! < numeros[i - 1]!) n += 1;
  return n;
}

async function bancoWeb(client: DbClient): Promise<string> {
  await migrateDatabase(client);
  const db = client.db;
  await db.insert(organizations).values({ id: ORG, name: "Organización de prueba", timezone: "Europe/Madrid" });
  await db.insert(channels).values({
    id: CHANNEL,
    organizationId: ORG,
    provider: "simulated",
    displayName: "Canal de prueba",
    externalAccountId: randomUUID(),
    status: "active",
    capabilities: {},
  });
  const [contacto] = await db.insert(contacts).values({ organizationId: ORG, displayName: "Cliente" }).returning({ id: contacts.id });
  await db.insert(contactIdentities).values({ organizationId: ORG, contactId: contacto!.id, channelId: CHANNEL, externalId: CONTACT });
  const [conv] = await db
    .insert(conversations)
    .values({
      organizationId: ORG,
      channelId: CHANNEL,
      contactId: contacto!.id,
      identityId: channelIdentityId(ORG, CONTACT),
      automode: "AI_ON",
      version: 0,
    })
    .returning({ id: conversations.id });
  return conv!.id;
}

describe.skipIf(!ACTIVA)("medición de la entrega ordenada del gateway (solo con MCG_PRUEBA_CARGA=1)", () => {
  it(
    `entrega ${ORDEN} de ${N} mensajes`,
    async () => {
      // ---- Gateway ----
      fs.mkdirSync(DIR, { recursive: true });
      const fichero = path.join(DIR, `gateway-${ORDEN}-${N}.sqlite`);
      for (const sufijo of ["", "-wal", "-shm"]) fs.rmSync(fichero + sufijo, { force: true });
      const h = makeHarness({ file: fichero, config: { stageMaxPerChat: TOPE } });
      let rssMax = process.memoryUsage().rss;
      let etapaMax = 0;
      const muestra = () => {
        rssMax = Math.max(rssMax, process.memoryUsage().rss);
        etapaMax = Math.max(etapaMax, h.store.stagedCount(CONTACT));
      };

      const tGateway0 = performance.now();
      if (ORDEN === "desc") {
        const paginas = paginasDescendentes(N);
        let indice = 0;
        h.net.fetchOlder.mockImplementation(async () => {
          muestra();
          const sid = `sid-${indice}`;
          const pagina = paginas[indice] ?? [];
          indice += 1;
          setImmediate(() => h.service.captureSync(syncBatch({ messages: pagina, onDemandSessionId: sid })));
          return sid;
        });
        h.service.anchorRealtime(entrante("ANCLA", N + 1));
        await h.service.drain();
      } else {
        const lote: WAMessage[] = [];
        for (let k = 1; k <= N; k += 1) lote.push(entrante(`M${k}`, k));
        h.service.captureSync(syncBatch({ messages: lote, isLatest: true }));
        await h.service.drain();
      }
      const gatewayMs = performance.now() - tGateway0;
      muestra();

      const eventos: HistoryEventV2[] = h.core.posted.filter((e) => e.providerMessageId.startsWith("M"));
      const numeros = eventos.map((e) => Number(e.providerMessageId.slice(1)));
      const gateway = {
        ms: Math.round(gatewayMs),
        rssMaxMb: mb(rssMax),
        rssFinalMb: mb(process.memoryUsage().rss),
        etapaMaxFilas: etapaMax,
        dbMb: mb(fs.statSync(fichero).size),
        eventos: eventos.length,
        inversionesLlegada: inversiones(numeros),
      };

      // ---- Web (núcleo sobre PGlite en memoria, mismos eventos y orden) ----
      const client = await openDatabase();
      const conversationId = await bancoWeb(client);
      const ids = { next: () => randomUUID() };
      const repos = createRepositories(client.db, ids);
      const deps = {
        conversations: repos.conversations,
        messages: repos.messages,
        contacts: repos.contacts,
        uow: crearUnidadDeTrabajo(client, ids),
        clock: { now: () => T0 },
        ids,
      };
      let rssWebMax = process.memoryUsage().rss;
      let ingestaMs = 0;
      let cierreMs = 0;
      let procesados = 0;
      for (let i = 0; i < eventos.length; i += 100) {
        const t0 = performance.now();
        for (const event of eventos.slice(i, i + 100)) {
          const r = await ingestHistoryEvent({ event, organizationId: ORG, channelId: CHANNEL, signatureVerified: true }, deps);
          if (!r.ok) throw new Error(`ingesta rechazada: ${JSON.stringify(r)}`);
          procesados += 1;
          if (procesados % 100 === 0) rssWebMax = Math.max(rssWebMax, process.memoryUsage().rss);
        }
        const t1 = performance.now();
        await cerrarLoteHistorial({ organizationId: ORG, conversationIds: [conversationId] }, deps);
        ingestaMs += t1 - t0;
        cierreMs += performance.now() - t1;
      }

      const filas = (await client.db.execute(
        `SELECT provider_message_id AS pmid FROM messages WHERE conversation_id = '${conversationId}' ORDER BY seq`,
      )) as unknown as { rows?: Array<{ pmid: string }> } | Array<{ pmid: string }>;
      const listado = Array.isArray(filas) ? filas : (filas.rows ?? []);
      const enOrdenDeSeq = listado.map((f) => Number(String(f.pmid).slice(1)));
      const dead = (await client.db.execute("SELECT COALESCE(n_dead_tup, 0) AS muertas FROM pg_stat_user_tables WHERE relname = 'messages'")) as unknown as {
        rows?: Array<{ muertas: number }>;
      } | Array<{ muertas: number }>;
      const deadRows = Array.isArray(dead) ? dead : (dead.rows ?? []);
      const web = {
        ingestaMs: Math.round(ingestaMs),
        cierreMs: Math.round(cierreMs),
        totalMs: Math.round(ingestaMs + cierreMs),
        rssMaxMb: mb(rssWebMax),
        rssFinalMb: mb(process.memoryUsage().rss),
        mensajesEnBase: listado.length,
        inversionesEnSeq: inversiones(enOrdenDeSeq),
        tuplasMuertas: Number(deadRows[0]?.muertas ?? 0),
      };
      await client.close();

      const resultado = { orden: ORDEN, n: N, tope: TOPE, gateway, web, fecha: new Date().toISOString() };
      console.log(`MEDICION ${JSON.stringify(resultado)}`);
      if (SALIDA) fs.writeFileSync(SALIDA, JSON.stringify(resultado, null, 2));
      expect(web.mensajesEnBase).toBe(N);
      if (TOPE > 1) expect(gateway.inversionesLlegada).toBe(0);
    },
    3_600_000,
  );
});

/** Fila de etapa de tamaño realista: el evento de historial completo, como lo guarda el servicio. */
function payloadDeEtapa(k: number) {
  return {
    event: {
      schemaVersion: 2,
      organizationId: ORG,
      channelId: CHANNEL,
      provider: "baileys-gateway",
      providerMessageId: `P${k}`,
      chatJid: CONTACT,
      chatKind: "individual",
      chatDisplayName: "Ana Ruiz",
      direction: k % 5 === 0 ? "outbound" : "inbound",
      senderJid: null,
      senderDisplayName: null,
      occurredAt: new Date((BASE_SEGUNDOS_PRUEBA + k) * 1000).toISOString(),
      quotedProviderMessageId: null,
      editedAt: null,
      deletedAt: null,
      content: { type: "text", text: `mensaje de prueba número ${k} con texto para que la fila pese lo que pesa una real` },
      origin: "history",
    },
  };
}

describe.skipIf(!ACTIVA)("bloqueo del bucle de eventos durante el volcado de la etapa (solo con MCG_PRUEBA_CARGA=1)", () => {
  it("mide el volcado síncrono de una etapa del tamaño del tope por chat", () => {
    const filas = Number(process.env.MCG_CARGA_BLOQUEO_N ?? 20_000);
    fs.mkdirSync(DIR, { recursive: true });
    const fichero = path.join(DIR, `bloqueo-${filas}.sqlite`);
    for (const sufijo of ["", "-wal", "-shm"]) fs.rmSync(fichero + sufijo, { force: true });
    const store = new HistoryStore(fichero);

    const tEtapa0 = performance.now();
    for (let k = 1; k <= filas; k += 1) {
      store.stage(CONTACT, `${CONTACT}|P${k}|msg`, (BASE_SEGUNDOS_PRUEBA + k) * 1000, `P${k}`, "message", payloadDeEtapa(k), 1);
    }
    const etapaMs = performance.now() - tEtapa0;

    // El volcado es síncrono: el bucle de eventos no atiende nada hasta que termina, así que su duración es el bloqueo.
    const tVolcado0 = performance.now();
    const volcadas = store.flushStage(CONTACT, 2);
    const bloqueoMs = performance.now() - tVolcado0;

    const resultado = {
      filas,
      tamanoBaseMb: mb(fs.statSync(fichero).size),
      etapaMs: Math.round(etapaMs),
      volcadoBloqueoMs: Math.round(bloqueoMs * 10) / 10,
      volcadasEnCola: volcadas,
    };
    console.log(`BLOQUEO ${JSON.stringify(resultado)}`);
    fs.writeFileSync(path.join(DIR, `bloqueo-${filas}.json`), JSON.stringify(resultado, null, 2));
    expect(volcadas).toBe(filas);
    store.close();
  }, 900_000);
});

