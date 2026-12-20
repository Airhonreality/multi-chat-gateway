import { sql } from "drizzle-orm";
import type { ContadoresBase } from "@agency/core";
import { type Db, withTenant } from "./connection";

/** JID de los estados de WhatsApp. Un estado guardado como conversación es un dato de C7 (se cuenta, no se resuelve). */
const JID_ESTADOS = "status@broadcast";

/**
 * Contadores de la base para el informe de pasada (C7 con D83, I-N2). Se calculan con COUNT en cada lectura (D60):
 * no hay nada guardado que pueda desfasarse.
 *
 * Número de cada elemento:
 * - contacto: su phone_e164, o el número de una identidad @s.whatsapp.net;
 * - conversación de teléfono: el número de su JID;
 * - conversación @lid: el número de su contacto, por el alias de la identidad @lid o por la propia conversación.
 * Un número con más de una conversación o más de un contacto es un par duplicado y cuenta una sola vez (D83).
 * Los grupos y los estados no tienen número. Los estados (status@broadcast) se cuentan aparte: conversaciones y
 * mensajes (C7).
 *
 * Regla de nombre: la misma que esNombreReal (packages/core/src/identity.ts), escrita en SQL con clases POSIX para no
 * depender del escapado de barras. packages/db/test/pipeline-informe.test.ts compara ambas.
 */
export async function leerContadoresBase(db: Db, organizationId: string): Promise<ContadoresBase> {
  return withTenant(db, organizationId, async (tx) => {
    const resultado = await tx.execute(sql`
      WITH numero_contacto AS (
        SELECT c.id AS contact_id, regexp_replace(c.phone_e164, '^[+]', '') AS numero
          FROM contacts c
         WHERE c.organization_id = ${organizationId} AND c.phone_e164 IS NOT NULL
        UNION
        SELECT ci.contact_id, regexp_replace(ci.external_id, '@s[.]whatsapp[.]net$', '')
          FROM contact_identities ci
         WHERE ci.organization_id = ${organizationId} AND ci.external_id LIKE '%@s.whatsapp.net'
      ),
      numero_conversacion AS (
        SELECT cv.id AS conversation_id, regexp_replace(cv.chat_jid, '@s[.]whatsapp[.]net$', '') AS numero
          FROM conversations cv
         WHERE cv.organization_id = ${organizationId} AND cv.chat_jid LIKE '%@s.whatsapp.net'
        UNION
        SELECT cv.id, nc.numero
          FROM conversations cv
          JOIN contact_identities ci ON ci.organization_id = cv.organization_id AND ci.external_id = cv.chat_jid
          JOIN numero_contacto nc ON nc.contact_id = ci.contact_id
         WHERE cv.organization_id = ${organizationId} AND cv.chat_jid LIKE '%@lid'
        UNION
        SELECT cv.id, nc.numero
          FROM conversations cv
          JOIN numero_contacto nc ON nc.contact_id = cv.contact_id
         WHERE cv.organization_id = ${organizationId} AND cv.chat_jid LIKE '%@lid'
      ),
      pares AS (
        SELECT numero FROM numero_conversacion GROUP BY numero HAVING count(DISTINCT conversation_id) > 1
        UNION
        SELECT numero FROM numero_contacto GROUP BY numero HAVING count(DISTINCT contact_id) > 1
      ),
      nombre_contacto AS (
        SELECT c.id AS contact_id,
               regexp_replace(c.display_name, '^[[:space:]]+|[[:space:]]+$', '', 'g') AS nombre
          FROM contacts c
         WHERE c.organization_id = ${organizationId}
      )
      SELECT
        (SELECT count(*) FROM pares)::int AS pares_duplicados,
        (SELECT count(*) FROM conversations cv
          WHERE cv.organization_id = ${organizationId} AND cv.chat_jid LIKE '%@lid'
            AND NOT EXISTS (SELECT 1 FROM numero_conversacion nc WHERE nc.conversation_id = cv.id))::int AS lid_sin_numero,
        (SELECT count(*) FROM nombre_contacto n
          WHERE NOT EXISTS (SELECT 1 FROM numero_contacto nc WHERE nc.contact_id = n.contact_id)
            AND (n.nombre = ''
                 OR n.nombre = '(sin nombre)'
                 OR n.nombre LIKE '@%'
                 OR n.nombre ~ '@(lid|s[.]whatsapp[.]net|g[.]us|broadcast)$'
                 OR n.nombre ~ '^[+0-9[:space:]().-]+$'))::int AS sin_nombre_sin_numero,
        (SELECT count(*) FROM conversations cv
          WHERE cv.organization_id = ${organizationId} AND cv.chat_jid = ${JID_ESTADOS})::int AS status_conversaciones,
        (SELECT count(*) FROM messages m
          JOIN conversations cv ON cv.id = m.conversation_id AND cv.organization_id = m.organization_id
          WHERE m.organization_id = ${organizationId} AND cv.chat_jid = ${JID_ESTADOS})::int AS status_mensajes
    `);
    const filas = (Array.isArray(resultado) ? resultado : (resultado as unknown as { rows: unknown[] }).rows) as Array<{
      pares_duplicados: number;
      lid_sin_numero: number;
      sin_nombre_sin_numero: number;
      status_conversaciones: number;
      status_mensajes: number;
    }>;
    const fila = filas[0]!;
    return {
      paresDuplicados: Number(fila.pares_duplicados),
      lidSinNumero: Number(fila.lid_sin_numero),
      sinNombreSinNumero: Number(fila.sin_nombre_sin_numero),
      statusBroadcast: {
        conversaciones: Number(fila.status_conversaciones),
        mensajes: Number(fila.status_mensajes),
      },
    };
  });
}
