// Consolida conversaciones duplicadas del mismo contacto: una conversación @lid (ingesta en vivo) y
// otra de su número de teléfono (historial). Uso:
//   node scripts/db/merge-lid-conversations.mjs <dataDir> <pares.json> [--apply]
// Sin --apply hace un ensayo: calcula todo y deshace la transacción. Con --apply confirma.
//
// <pares.json>: [{ "lid": "280293961420929@lid", "lidConv": "<uuid>", "numConv": "<uuid>", "numJid": "573126314409@s.whatsapp.net" }]
//
// Qué hace por cada par (todo en una sola transacción):
//  - Comprueba guardas y aborta si no se cumplen: mensajes de la conversación @lid con seq contiguos,
//    posteriores a todos los de la conversación del número, sin borradores, ejecuciones de IA ni notas
//    ni envíos pendientes.
//  - Mueve los mensajes de la conversación @lid a la del número, con seq a continuación (en el mismo
//    orden de seq). No borra mensajes: cambia conversation_id y seq.
//  - Actualiza la conversación del número (last_seq, version, fechas y no leídos) y cierra la @lid
//    (status 'closed', sin no leídos). La fila de la @lid se conserva.
//  - Guarda como identidades del contacto del número el @lid y el JID de teléfono (contact_identities),
//    sin duplicar si ya existen.
// Reversión: los mensajes movidos tienen seq > last_seq previo de la conversación del número; la
// conversación @lid recupera su seq original restando ese last_seq previo. Ver el documento de la fusión.

import { readFileSync } from "node:fs";
import { PGlite } from "/home/airhon/Proyectos/multi_chat_gateway/packages/db/node_modules/@electric-sql/pglite/dist/index.js";

const [dataDir, pairsFile, flag] = process.argv.slice(2);
if (!dataDir || !pairsFile) {
  console.error("uso: merge-lid-conversations.mjs <dataDir> <pares.json> [--apply]");
  process.exit(2);
}
const apply = flag === "--apply";
const pairs = JSON.parse(readFileSync(pairsFile, "utf8"));

const db = await PGlite.create({ dataDir });
const report = [];

class GuardError extends Error {}
const guard = (cond, msg) => {
  if (!cond) throw new GuardError(msg);
};

async function mergePair(tx, pair) {
  const one = async (sql, params = []) => (await tx.query(sql, params)).rows[0];
  const lid = await one(`select * from conversations where id = $1`, [pair.lidConv]);
  const num = await one(`select * from conversations where id = $1`, [pair.numConv]);
  guard(lid && num, `${pair.lid}: falta una de las conversaciones`);
  guard(lid.id !== num.id, `${pair.lid}: misma conversación`);
  guard(lid.organization_id === num.organization_id && lid.channel_id === num.channel_id, `${pair.lid}: distinta org/canal`);
  guard(lid.status !== "closed", `${pair.lid}: la conversación @lid ya estaba cerrada`);
  guard(num.status !== "closed", `${pair.lid}: la conversación del número está cerrada`);

  const refs = await one(
    `select (select count(*) from ai_drafts where conversation_id = $1)::int d,
            (select count(*) from ai_runs where conversation_id = $1)::int r,
            (select count(*) from notes where conversation_id = $1)::int n,
            (select count(*) from messages where conversation_id = $1 and status in ('queued','sending'))::int q`,
    [lid.id],
  );
  guard(refs.d === 0 && refs.r === 0 && refs.n === 0 && refs.q === 0, `${pair.lid}: referencias pendientes ${JSON.stringify(refs)}`);

  const lidMsgs = (await tx.query(`select id, seq, created_at from messages where conversation_id = $1 order by seq`, [lid.id])).rows;
  guard(lidMsgs.length > 0, `${pair.lid}: la conversación @lid no tiene mensajes`);
  guard(lidMsgs.every((m, i) => m.seq === i + 1), `${pair.lid}: seq no contiguos en la conversación @lid`);
  guard(Number(lid.last_seq) === lidMsgs.length, `${pair.lid}: last_seq de la @lid no coincide con sus mensajes`);

  const span = await one(`select max(created_at) as mx from messages where conversation_id = $1`, [num.id]);
  if (span?.mx) {
    const minLid = lidMsgs.reduce((a, m) => (m.created_at < a ? m.created_at : a), lidMsgs[0].created_at);
    guard(new Date(minLid) > new Date(span.mx), `${pair.lid}: mensajes entrelazados en el tiempo; no se fusiona automáticamente`);
  }

  const prevLastSeq = Number(num.last_seq);
  const k = lidMsgs.length;
  await tx.query(
    `update messages set conversation_id = $1, seq = $2 + x.rn
       from (select m.id as mid, row_number() over (order by m.seq)::int as rn
               from messages m where m.conversation_id = $3) x
      where messages.id = x.mid`,
    [num.id, prevLastSeq, lid.id],
  );

  const lastMessageAt = [lid.last_message_at, num.last_message_at].filter(Boolean).sort().pop() ?? null;
  const lastInboundAt = [lid.last_inbound_at, num.last_inbound_at].filter(Boolean).sort().pop() ?? null;
  await tx.query(
    `update conversations set last_seq = $2, version = version + 1, last_message_at = $3, last_inbound_at = $4,
            unread_count = unread_count + $5, updated_at = now() where id = $1`,
    [num.id, prevLastSeq + k, lastMessageAt, lastInboundAt, Number(lid.unread_count)],
  );
  await tx.query(
    `update conversations set status = 'closed', unread_count = 0, version = version + 1, updated_at = now() where id = $1`,
    [lid.id],
  );

  for (const externalId of [pair.lid, pair.numJid]) {
    await tx.query(
      `insert into contact_identities (organization_id, contact_id, channel_id, external_id, first_seen_at, last_seen_at)
       values ($1, $2, $3, $4, now(), now())
       on conflict (channel_id, external_id) do nothing`,
      [num.organization_id, num.contact_id, num.channel_id, externalId],
    );
  }

  const after = await one(`select count(*)::int n, max(seq)::int mx from messages where conversation_id = $1`, [num.id]);
  report.push({
    lid: pair.lid,
    lidConversationId: lid.id,
    numberConversationId: num.id,
    numberContactId: num.contact_id,
    movedMessages: k,
    numberLastSeqBefore: prevLastSeq,
    numberLastSeqAfter: after.mx,
    numberMessagesAfter: after.n,
    lidConversationStatusAfter: "closed",
  });
}

const results = [];
for (const pair of pairs) {
  try {
    await db.transaction(async (tx) => {
      await mergePair(tx, pair);
      if (!apply) throw new GuardError("__ensayo__");
    });
    results.push({ lid: pair.lid, ok: true });
  } catch (err) {
    if (err instanceof GuardError && err.message === "__ensayo__") {
      results.push({ lid: pair.lid, ok: true, dryRun: true });
    } else {
      results.push({ lid: pair.lid, ok: false, error: err.message });
    }
  }
}
// Cada par va en su propia transacción; en ensayo se deshace todo lo que se calculó.
console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", results, report }, null, 2));
await db.close();
