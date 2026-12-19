import { nombreRealWhatsapp } from "@agency/db";
import { hashIdentificador } from "./export-gateway";

/**
 * Normalización de nombres provisionales ya guardados (handles, "(sin nombre)", números). La regla es la misma que
 * la de escritura (nombreRealWhatsapp): un valor que no es nombre real se sustituye por el nombre real del gateway
 * para el mismo teléfono o alias @lid; si no hay, el contacto queda con "" y el chat con NULL (el texto que se muestra
 * lo decide la interfaz, ver nombreVisibleContacto). Un nombre real nunca se cambia.
 *
 * Diseñada para ejecutarse con la web parada (PGlite no admite dos escritores). Por defecto no escribe (dry-run).
 */

/** Consultas SQL (PGlite, o la transacción de PGlite dentro de transaction). */
export interface ConsultaSql {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}

/** Subconjunto de PGlite que usa la normalización: consultas y transacciones. */
export interface ClienteSql extends ConsultaSql {
  transaction<T>(fn: (tx: ConsultaSql) => Promise<T>): Promise<T>;
}

export interface OpcionesNormalizacion {
  /** false (por defecto en el script): cuenta los cambios sin escribir. */
  aplicar: boolean;
  /** Nombres reales del gateway por identificador hasheado (ver leerExportNombres). */
  nombresGateway: ReadonlyMap<string, string>;
  /** Misma clave que usó el export del gateway. */
  clave: string;
}

export interface InformeNormalizacion {
  aplicado: boolean;
  contactos: {
    total: number;
    reales: number;
    aCompletarDesdeGateway: number;
    aVaciar: number;
    provisionalesSinCambio: number;
  };
  chats: {
    conNombre: number;
    reales: number;
    aCompletarDesdeGateway: number;
    aAnular: number;
  };
}

interface FilaContacto {
  id: string;
  nombre: string;
  telefono: string | null;
  lids: string[] | null;
}

interface FilaChat {
  id: string;
  nombre: string;
  jid: string | null;
  telefono: string | null;
  lids: string[] | null;
}

/** Identificadores de WhatsApp que pueden tener el nombre real de un contacto: su número y sus alias @lid. */
function candidatosDeContacto(telefono: string | null, lids: string[] | null): string[] {
  const digitos = telefono?.replace(/\D/g, "") ?? "";
  return [...(digitos ? [`${digitos}@s.whatsapp.net`] : []), ...(lids ?? [])];
}

function nombreDelGateway(candidatos: string[], opciones: OpcionesNormalizacion): string | null {
  for (const jid of candidatos) {
    const nombre = opciones.nombresGateway.get(hashIdentificador(opciones.clave, jid));
    if (nombre) return nombre;
  }
  return null;
}

export async function normalizarNombres(pg: ClienteSql, opciones: OpcionesNormalizacion): Promise<InformeNormalizacion> {
  const informe: InformeNormalizacion = {
    aplicado: opciones.aplicar,
    contactos: { total: 0, reales: 0, aCompletarDesdeGateway: 0, aVaciar: 0, provisionalesSinCambio: 0 },
    chats: { conNombre: 0, reales: 0, aCompletarDesdeGateway: 0, aAnular: 0 },
  };

  const contactos = await pg.query<FilaContacto>(`
    select c.id, c.display_name as nombre, c.phone_e164 as telefono,
      coalesce((select array_agg(ci.external_id order by ci.external_id) from contact_identities ci
                where ci.contact_id = c.id and ci.external_id like '%@lid'), '{}'::text[]) as lids
    from contacts c
    order by c.id`);
  const cambiosContactos: Array<{ id: string; valor: string }> = [];
  for (const f of contactos.rows) {
    informe.contactos.total++;
    if (nombreRealWhatsapp(f.nombre) !== null) {
      informe.contactos.reales++;
      continue;
    }
    const nuevo = nombreDelGateway(candidatosDeContacto(f.telefono, f.lids), opciones) ?? "";
    if (nuevo === f.nombre) {
      informe.contactos.provisionalesSinCambio++;
      continue;
    }
    cambiosContactos.push({ id: f.id, valor: nuevo });
    if (nuevo === "") informe.contactos.aVaciar++;
    else informe.contactos.aCompletarDesdeGateway++;
  }

  const chats = await pg.query<FilaChat>(`
    select cv.id, cv.chat_display_name as nombre, cv.chat_jid as jid, c.phone_e164 as telefono,
      coalesce((select array_agg(ci.external_id order by ci.external_id) from contact_identities ci
                where ci.contact_id = c.id and ci.external_id like '%@lid'), '{}'::text[]) as lids
    from conversations cv
    left join contacts c on c.id = cv.contact_id
    where cv.chat_display_name is not null
    order by cv.id`);
  const cambiosChats: Array<{ id: string; valor: string | null }> = [];
  for (const f of chats.rows) {
    informe.chats.conNombre++;
    if (nombreRealWhatsapp(f.nombre) !== null) {
      informe.chats.reales++;
      continue;
    }
    // Primero el JID del propio chat (un grupo o un @lid), luego el número y los alias del contacto.
    const candidatos = [...(f.jid ? [f.jid] : []), ...candidatosDeContacto(f.telefono, f.lids)];
    const nuevo = nombreDelGateway(candidatos, opciones);
    cambiosChats.push({ id: f.id, valor: nuevo });
    if (nuevo === null) informe.chats.aAnular++;
    else informe.chats.aCompletarDesdeGateway++;
  }

  if (opciones.aplicar && (cambiosContactos.length > 0 || cambiosChats.length > 0)) {
    await pg.transaction(async (tx) => {
      for (const c of cambiosContactos) {
        await tx.query(`update contacts set display_name = $1 where id = $2`, [c.valor, c.id]);
      }
      for (const c of cambiosChats) {
        await tx.query(`update conversations set chat_display_name = $1 where id = $2`, [c.valor, c.id]);
      }
    });
  }
  return informe;
}
