// Reinicia SOLO los datos de conversación de una base PGlite de la web (multi_chat_gateway).
//
// Uso:
//   node scripts/operacion/reiniciar-conversaciones.mjs --dir <carpeta-pglite> --contar
//   node scripts/operacion/reiniciar-conversaciones.mjs --dir <carpeta-pglite> --ejecutar
//
// Salvaguardas:
//  - --dir es obligatorio; no hay carpeta por defecto. La carpeta debe existir y tener PG_VERSION:
//    el script nunca crea una base nueva.
//  - Si --dir es la base viva (~/.local/share/multichatgateway/pglite) hay que repetir la misma ruta en
//    --confirmar-viva. Antes, para la aplicación web.
//  - Si existe postmaster.pid, la base puede estar abierta: PGlite lo crea al abrir y lo borra al cerrar,
//    y no comprueba bloqueos. Se niega salvo --ignorar-postmaster-pid.
//  - --contar solo lee. --ejecutar borra en UNA transacción: si una tabla conservada cambia de conteo o una
//    tabla purgada no queda a cero, hace ROLLBACK y sale con código 1.
//  - No imprime contenido (texto de mensajes, teléfonos, tokens, claves): solo nombres de tabla y conteos.
//
// Tablas a purgar, en orden de borrado (hijos antes que padres). Todas se vacían completas.
//   message_receipts        FK message_id -> messages (cascade).
//   ai_drafts               FK conversation_id -> conversations (cascade); message_id y ai_run_id -> set null.
//   validation_findings     FK ai_run_id -> ai_runs (cascade). Va con sus ejecuciones de IA.
//   ai_runs                 conversation_id y triggering_message_id -> set null. Guardan input/output de IA
//                           sobre mensajes de la conversación. No tienen FK a configuración: prompt_version_id
//                           y model_profile_id son referencias sin FK y la configuración no se toca.
//   notes                   FK contact_id -> contacts (cascade).
//   quotes                  FK contact_id -> contacts (cascade).
//   contact_tags            FK contact_id -> contacts (cascade). Se conserva tags: no tiene FK a contacts.
//   contact_identities      FK contact_id -> contacts (cascade).
//   messages                FK conversation_id -> conversations (cascade).
//   conversations           FK contact_id -> contacts (set null).
//   contacts
//   media_objects           Sin FK a mensajes: metadatos de medios del historial. Los binarios que existan
//                           fuera de la base no se borran.
//   history_import_progress Progreso de importación del historial por canal (sin FK a conversaciones).
//   inbound_events          Eventos entrantes en crudo.
//   pending_receipts        Recibos de entrega que llegaron antes que su mensaje.
//   outbox                  Cola de salida: se vacía completa, sin filtrar por tipo (0 filas en la base actual).
//
// Todo lo demás se conserva y debe quedar con el mismo conteo. Incluye user, organizations, memberships,
// channels, gateways, installation, app_settings, secrets, personas, audit_log, session, account,
// verification, ai_budget_usage, ai_run_claims (dedupe de sistema, sin FK), tags, segments, projects,
// pipeline_stages, catalog_items, data_sources, agents, flows, tool_sources y tool_defs.
//
// Efecto colateral que se avisa y se cuenta, pero no bloquea: projects.contact_id -> contacts (set null).
// Los proyectos conservados quedan sin contacto si ese contacto se borra.

import { parseArgs } from "node:util";
import { existsSync, realpathSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const RAIZ_DB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "packages", "db");
const RUTA_VIVA = path.join(os.homedir(), ".local", "share", "multichatgateway", "pglite");

const PURGA = [
  "message_receipts",
  "ai_drafts",
  "validation_findings",
  "ai_runs",
  "notes",
  "quotes",
  "contact_tags",
  "contact_identities",
  "messages",
  "conversations",
  "contacts",
  "media_objects",
  "history_import_progress",
  "inbound_events",
  "pending_receipts",
  "outbox",
];
const PURGA_SET = new Set(PURGA);

// Tablas que el encargo nombra como conservadas. Se comprueba que existen; además se conserva todo lo que no esté en PURGA.
const CONSERVADAS_NOMBRADAS = [
  "user",
  "organizations",
  "memberships",
  "channels",
  "gateways",
  "installation",
  "app_settings",
  "secrets",
  "personas",
  "audit_log",
];

const ACCION_FK = { a: "NO ACTION", r: "RESTRICT", c: "CASCADE", n: "SET NULL", d: "SET DEFAULT" };

const USO = `uso:
  node scripts/operacion/reiniciar-conversaciones.mjs --dir <carpeta-pglite> --contar
  node scripts/operacion/reiniciar-conversaciones.mjs --dir <carpeta-pglite> --ejecutar
opciones:
  --confirmar-viva <ruta>    obligatoria, con la misma ruta, si --dir es la base viva
  --ignorar-postmaster-pid   abre aunque exista postmaster.pid (base abierta o cierre no limpio)
  --ayuda                    muestra este texto`;

class ErrorRollback extends Error {
  constructor(motivo, detalles = []) {
    super(motivo);
    this.detalles = detalles;
  }
}

const comillas = (id) => `"${String(id).replaceAll('"', '""')}"`;
const clave = (t) => (t.schema === "public" ? t.name : `${t.schema}.${t.name}`);
const esPurga = (t) => t.schema === "public" && PURGA_SET.has(t.name);
const primeraLinea = (e) => String(e?.message ?? e).split("\n")[0];
const fila = (nombre, valor) => `  ${nombre.padEnd(34)} ${String(valor).padStart(10)}`;
const expandir = (p) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);
const rutaReal = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return path.resolve(p);
  }
};

function fallo(codigo, mensaje) {
  console.error(`error: ${mensaje}`);
  return codigo;
}

async function leerTablas(ejecutor) {
  const r = await ejecutor.query(
    "select table_schema as s, table_name as t from information_schema.tables " +
      "where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema') order by 1, 2",
  );
  return r.rows.map((f) => ({ schema: f.s, name: f.t }));
}

async function contar(ejecutor, tablas) {
  const cuenta = {};
  for (const t of tablas) {
    const r = await ejecutor.query(`select count(*)::int as n from ${comillas(t.schema)}.${comillas(t.name)}`);
    cuenta[clave(t)] = r.rows[0].n;
  }
  return cuenta;
}

// FKs desde tablas que NO se purgan hacia tablas que sí. Cada una cambia filas conservadas (o las bloquea).
async function efectosColaterales(ejecutor) {
  const lista = PURGA.map((n) => `'${n}'`).join(", ");
  const fks = await ejecutor.query(`
    select nh.nspname as h_schema, ch.relname as h_tabla, cp.relname as p_tabla, c.conname as nombre,
           c.confdeltype::text as accion, array_length(c.conkey, 1) as ncols,
           (select a.attname from pg_attribute a where a.attrelid = c.conrelid and a.attnum = c.conkey[1]) as columna
      from pg_constraint c
      join pg_class ch on ch.oid = c.conrelid
      join pg_namespace nh on nh.oid = ch.relnamespace
      join pg_class cp on cp.oid = c.confrelid
      join pg_namespace np on np.oid = cp.relnamespace
     where c.contype = 'f' and np.nspname = 'public' and cp.relname in (${lista})
     order by 1, 2, 3, 4`);
  const efectos = [];
  for (const f of fks.rows) {
    const hijo = { schema: f.h_schema, name: f.h_tabla };
    if (esPurga(hijo)) continue;
    if (f.ncols !== 1) throw new Error(`FK multicolumna no soportada por el script: ${f.nombre}`);
    const r = await ejecutor.query(
      `select count(*)::int as n from ${comillas(f.h_schema)}.${comillas(f.h_tabla)} where ${comillas(f.columna)} is not null`,
    );
    efectos.push({
      hijo: clave(hijo),
      columna: f.columna,
      padre: f.p_tabla,
      accion: ACCION_FK[f.accion] ?? f.accion,
      bloquea: f.accion === "a" || f.accion === "r",
      filas: r.rows[0].n,
    });
  }
  return efectos;
}

function imprimirEfectos(efectos) {
  if (efectos.length === 0) {
    console.log("Efectos colaterales en tablas conservadas: ninguno.");
    return;
  }
  console.log("Efectos colaterales en tablas conservadas (FK hacia tablas purgadas):");
  for (const e of efectos) {
    const aviso = e.bloquea ? " [BLOQUEA si hay filas]" : "";
    console.log(`  ${e.hijo}.${e.columna} -> ${e.padre} (${e.accion}): ${e.filas} filas${aviso}`);
  }
}

function verificar(tablas, antes, despues) {
  const cambios = [];
  for (const t of tablas) {
    const k = clave(t);
    if (esPurga(t)) {
      if (despues[k] !== 0) cambios.push(`${k}: debía quedar a 0 y quedan ${despues[k]}`);
    } else if (despues[k] !== antes[k]) {
      cambios.push(`${k}: tabla conservada, cambió de ${antes[k]} a ${despues[k]}`);
    }
  }
  return cambios;
}

async function modoContar(pg, tablas, dir) {
  const cuenta = await contar(pg, tablas);
  const efectos = await efectosColaterales(pg);
  console.log(`Base: ${dir}`);
  console.log("Tablas a PURGAR (orden de borrado):");
  let totalPurga = 0;
  for (const nombre of PURGA) {
    console.log(fila(nombre, cuenta[nombre]));
    totalPurga += cuenta[nombre];
  }
  console.log("Tablas CONSERVADAS (deben quedar iguales):");
  let totalCons = 0;
  for (const t of tablas.filter((x) => !esPurga(x))) {
    console.log(fila(clave(t), cuenta[clave(t)]));
    totalCons += cuenta[clave(t)];
  }
  console.log(`Filas a purgar: ${totalPurga}. Filas conservadas: ${totalCons}.`);
  imprimirEfectos(efectos);
  return 0;
}

async function modoEjecutar(pg, tablas, dir) {
  console.log(`Base: ${dir}`);
  console.log("Modo --ejecutar: borra conversaciones y dependientes en UNA transacción.");
  let resultado;
  try {
    resultado = await pg.transaction(async (tx) => {
      const antes = await contar(tx, tablas);
      const efectos = await efectosColaterales(tx);
      const bloqueos = efectos.filter((e) => e.bloquea && e.filas > 0);
      if (bloqueos.length) {
        throw new ErrorRollback(
          "una tabla conservada referencia filas a purgar con una FK que bloquea el borrado",
          bloqueos.map((b) => `${b.hijo}.${b.columna} (${b.filas} filas)`),
        );
      }
      const directas = {};
      for (const nombre of PURGA) {
        const r = await tx.query(`delete from ${comillas("public")}.${comillas(nombre)}`);
        directas[nombre] = r.affectedRows ?? 0;
      }
      const despues = await contar(tx, tablas);
      const cambios = verificar(tablas, antes, despues);
      if (cambios.length) throw new ErrorRollback("la verificación no se cumple", cambios);
      return { antes, despues, directas, efectos };
    });
  } catch (e) {
    if (e instanceof ErrorRollback) {
      console.error(`ROLLBACK: ${e.message}. No cambió nada en la base.`);
      for (const d of e.detalles) console.error(`  - ${d}`);
    } else {
      console.error(`ROLLBACK por error SQL: ${primeraLinea(e)}. No cambió nada en la base.`);
    }
    return 1;
  }

  // COMMIT hecho. Se vuelve a leer la base para confirmar lo que quedó persistido.
  const releido = await contar(pg, tablas);
  const cambiosFinales = verificar(tablas, resultado.antes, releido);
  if (cambiosFinales.length) {
    console.error("error: tras COMMIT la relectura no coincide con la verificación:");
    for (const c of cambiosFinales) console.error(`  - ${c}`);
    return 1;
  }

  console.log("COMMIT correcto. Borrado directo por tabla y conteos antes/después:");
  console.log(`  ${"tabla".padEnd(34)} ${"antes".padStart(10)} ${"después".padStart(10)}  clase / borradas (DELETE directo)`);
  for (const t of tablas) {
    const k = clave(t);
    const clase = esPurga(t) ? `PURGADA / ${resultado.directas[k]}` : "conservada";
    console.log(`  ${k.padEnd(34)} ${String(resultado.antes[k]).padStart(10)} ${String(releido[k]).padStart(10)}  ${clase}`);
  }
  const nombradas = CONSERVADAS_NOMBRADAS.filter((n) => releido[n] === resultado.antes[n]).length;
  console.log(`Conservadas nombradas con conteo igual: ${nombradas}/${CONSERVADAS_NOMBRADAS.length}.`);
  imprimirEfectos(resultado.efectos);
  return 0;
}

async function correr(pg, dir, opt) {
  const rol = await pg.query("select rolsuper or rolbypassrls as ok from pg_roles where rolname = current_user");
  if (rol.rows[0]?.ok !== true) {
    return fallo(1, "la conexión no es superusuario ni tiene BYPASSRLS: RLS podría ocultar filas y los conteos no serían fiables.");
  }
  const tablas = await leerTablas(pg);
  const claves = new Set(tablas.map(clave));
  const faltan = [...PURGA, ...CONSERVADAS_NOMBRADAS].filter((n) => !claves.has(n));
  if (faltan.length) return fallo(1, `faltan tablas en la base (el esquema no coincide con el script): ${faltan.join(", ")}`);
  return opt.contar ? modoContar(pg, tablas, dir) : modoEjecutar(pg, tablas, dir);
}

async function main(argv) {
  let opt;
  try {
    ({ values: opt } = parseArgs({
      args: argv,
      options: {
        dir: { type: "string" },
        contar: { type: "boolean", default: false },
        ejecutar: { type: "boolean", default: false },
        "confirmar-viva": { type: "string" },
        "ignorar-postmaster-pid": { type: "boolean", default: false },
        ayuda: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (e) {
    return fallo(2, `${primeraLinea(e)}\n${USO}`);
  }
  if (opt.ayuda) {
    console.log(USO);
    return 0;
  }
  if (!opt.dir) return fallo(2, `falta --dir <carpeta-pglite>. No hay carpeta por defecto.\n${USO}`);
  if (opt.contar === opt.ejecutar) return fallo(2, `indica exactamente uno: --contar o --ejecutar.\n${USO}`);

  const dir = path.resolve(expandir(opt.dir));
  if (!existsSync(dir) || !statSync(dir).isDirectory()) {
    return fallo(1, `${dir} no existe o no es una carpeta. No se crea ninguna base.`);
  }
  if (!existsSync(path.join(dir, "PG_VERSION"))) {
    return fallo(1, `${dir} no es una base PGlite (falta PG_VERSION).`);
  }
  if (rutaReal(dir) === rutaReal(RUTA_VIVA)) {
    const confirmada = opt["confirmar-viva"] && rutaReal(path.resolve(expandir(opt["confirmar-viva"]))) === rutaReal(dir);
    if (!confirmada) {
      return fallo(
        1,
        `${dir} es la base VIVA. Para usarla, para la aplicación web y repite añadiendo --confirmar-viva ${dir}.`,
      );
    }
  }
  if (existsSync(path.join(dir, "postmaster.pid")) && !opt["ignorar-postmaster-pid"]) {
    return fallo(
      1,
      `existe postmaster.pid en ${dir}: la base puede estar abierta por la aplicación, o quedó de un cierre no limpio. ` +
        "Para la aplicación y repite. Si nadie usa la base, añade --ignorar-postmaster-pid.",
    );
  }

  let PGlite;
  try {
    const requerir = createRequire(pathToFileURL(path.join(RAIZ_DB, "package.json")));
    ({ PGlite } = await import(pathToFileURL(requerir.resolve("@electric-sql/pglite")).href));
  } catch (e) {
    return fallo(1, `no se puede cargar @electric-sql/pglite desde ${RAIZ_DB}: ${primeraLinea(e)}`);
  }

  const pg = new PGlite(dir);
  try {
    await pg.waitReady;
    return await correr(pg, dir, opt);
  } catch (e) {
    return fallo(1, `no se pudo operar sobre la base: ${primeraLinea(e)}`);
  } finally {
    await pg.close().catch(() => undefined);
  }
}

main(process.argv.slice(2))
  .then((codigo) => {
    process.exitCode = codigo;
  })
  .catch((e) => {
    console.error(`error inesperado: ${primeraLinea(e)}`);
    process.exitCode = 1;
  });
