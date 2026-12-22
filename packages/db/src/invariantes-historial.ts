import { sql } from "drizzle-orm";
import { type Db } from "./connection";

/**
 * Medición de las invariantes del historial sobre una base (solo lectura). Es la vara con la que se mide la reparación
 * y las pruebas: las consultas van en SQL escrito aquí, independiente de la lógica de core que se está verificando.
 *
 * - R1: ningún providerMessageId se repite en un canal.
 * - R2: cada chat con mensajes tiene last_message_at igual al máximo instante contable; su seq sigue el orden
 *   cronológico (instante, providerMessageId, id) sin inversiones; y su numeración es 1..N, consecutiva, con lastSeq = N.
 *
 * Todas las cifras esperadas después de una reparación completa son 0.
 */
export interface InvariantesHistorial {
  chats: number;
  chatsConMensajes: number;
  mensajes: number;
  /** R1: filas de (canal, providerMessageId) repetido. Esperado 0. */
  duplicadosProviderMessageId: number;
  /** R2: chats con mensajes y last_message_at NULL. Esperado 0. */
  chatsSinUltimoMensajeNulo: number;
  /** R2: chats con mensajes cuyo last_message_at no es el máximo instante contable. Esperado 0. */
  chatsUltimoMensajeDistinto: number;
  /** R2: pares (i, j) con seq_i < seq_j pero instante de i posterior al de j, dentro del mismo chat. Esperado 0. */
  inversiones: number;
  /** R2: mensajes cuyo seq no coincide con su posición cronológica. Esperado 0. */
  mensajesFueraDePosicion: number;
  /** R2: chats cuya numeración no es 1..N consecutiva o cuyo lastSeq no es N. Esperado 0. */
  chatsSecuenciaRota: number;
}

type Fila = Record<string, unknown>;

async function filas(db: Db, consulta: ReturnType<typeof sql>): Promise<Fila[]> {
  // PGlite devuelve { rows }; postgres.js devuelve el array directamente (mismo criterio que auth-membership.ts).
  const res: unknown = await db.execute(consulta);
  return (Array.isArray(res) ? res : (res as { rows: Fila[] }).rows) as Fila[];
}

function contar(rows: Fila[], columna: string): number {
  return Number(rows[0]?.[columna] ?? 0);
}

/** Mide R1 y R2 sobre toda la base. No escribe nada. */
export async function medirInvariantesHistorial(db: Db): Promise<InvariantesHistorial> {
  const [totales] = await filas(
    db,
    sql`select
          (select count(*)::int from conversations) as chats,
          (select count(distinct conversation_id)::int from messages) as chats_con_mensajes,
          (select count(*)::int from messages) as mensajes`,
  );

  const [r1] = await filas(
    db,
    sql`select count(*)::int as n from (
          select cv.channel_id, m.provider_message_id
            from messages m join conversations cv on cv.id = m.conversation_id
           where m.provider_message_id is not null
           group by cv.channel_id, m.provider_message_id
          having count(*) > 1) t`,
  );

  // H1: un aviso de sistema no cuenta como último mensaje. Un chat de solo avisos debe tener last_message_at NULL.
  const [sinUltimo] = await filas(
    db,
    sql`select count(*)::int as n from conversations cv
         where exists (select 1 from messages m where m.conversation_id = cv.id and m.content_type <> 'system')
           and cv.last_message_at is null`,
  );

  const [ultimoDistinto] = await filas(
    db,
    sql`with instantes as (
          select m.conversation_id,
                 case when m.origin = 'history' then m.occurred_at else coalesce(m.occurred_at, m.created_at) end as i
            from messages m
           where m.status not in ('draft', 'queued', 'sending', 'canceled')
             and m.content_type <> 'system'),
        esperado as (
          select conversation_id, max(i) as u
            from instantes
           where i >= '2001-09-09T01:46:40Z'::timestamptz and i < '2100-01-01T00:00:00Z'::timestamptz
           group by conversation_id)
        select count(*)::int as n
          from conversations cv left join esperado e on e.conversation_id = cv.id
         where exists (select 1 from messages m where m.conversation_id = cv.id)
           and cv.last_message_at is distinct from e.u`,
  );

  const [fueraPosicion] = await filas(
    db,
    sql`select count(*)::int as n from (
          select seq, row_number() over (
                   partition by conversation_id
                   order by coalesce(occurred_at, created_at), coalesce(provider_message_id, '') collate "C", id::text collate "C"
                 ) as rn
            from messages) t
         where rn <> seq`,
  );

  const [secuencia] = await filas(
    db,
    sql`select count(*)::int as n from (
          select cv.id, cv.last_seq, count(m.id) as n, min(m.seq) as mn, max(m.seq) as mx
            from conversations cv left join messages m on m.conversation_id = cv.id
           group by cv.id, cv.last_seq) t
         where n > 0 and (mn <> 1 or mx <> n or last_seq <> n)`,
  );

  const inversiones = await contarInversiones(db);

  return {
    chats: contar([totales ?? {}], "chats"),
    chatsConMensajes: contar([totales ?? {}], "chats_con_mensajes"),
    mensajes: contar([totales ?? {}], "mensajes"),
    duplicadosProviderMessageId: contar([r1 ?? {}], "n"),
    chatsSinUltimoMensajeNulo: contar([sinUltimo ?? {}], "n"),
    chatsUltimoMensajeDistinto: contar([ultimoDistinto ?? {}], "n"),
    inversiones,
    mensajesFueraDePosicion: contar([fueraPosicion ?? {}], "n"),
    chatsSecuenciaRota: contar([secuencia ?? {}], "n"),
  };
}

/**
 * Inversiones por chat: pares (i, j) con seq_i < seq_j y clave de i > clave de j. La clave es (instante, providerMessageId,
 * id) con el mismo criterio que la etapa, pero escrito aquí a propósito para no depender de ella. O(n^2) por chat.
 */
async function contarInversiones(db: Db): Promise<number> {
  const rows = await filas(
    db,
    sql`select m.conversation_id, m.id::text as id, m.seq,
               coalesce(m.occurred_at, m.created_at) as instante,
               coalesce(m.provider_message_id, '') as pmid
          from messages m
         order by m.conversation_id, m.seq`,
  );
  let total = 0;
  let actual: string | null = null;
  let grupo: Array<{ instante: number; pmid: string; id: string }> = [];
  const cerrar = () => {
    for (let i = 0; i < grupo.length; i++) {
      for (let j = i + 1; j < grupo.length; j++) {
        const a = grupo[i]!;
        const b = grupo[j]!;
        const aMayor =
          a.instante !== b.instante ? a.instante > b.instante : a.pmid !== b.pmid ? a.pmid > b.pmid : a.id > b.id;
        if (aMayor) total++;
      }
    }
  };
  for (const row of rows) {
    const conv = String(row.conversation_id);
    if (conv !== actual) {
      cerrar();
      grupo = [];
      actual = conv;
    }
    grupo.push({
      instante: new Date(row.instante as string | Date).getTime(),
      pmid: String(row.pmid),
      id: String(row.id),
    });
  }
  cerrar();
  return total;
}
