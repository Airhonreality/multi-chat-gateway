import { randomUUID } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabase } from "../src/connection";
import { migrateDatabase, resolveMigrationsFolder } from "../src/migrate";
import { DrizzleContactRepository } from "../src/repositories";

/**
 * Migración 0013 (unidad 2b): rango y marca de cada nombre guardado (DP2). Es aditiva: solo añade columnas nullable,
 * no borra nada y deja a las filas anteriores sin rango (cuentan como 0). Se prueba solo con bases temporales en memoria.
 */

const TAG = "0013_nombres_rango_marca";
const CARPETA = resolveMigrationsFolder();
const temporales: string[] = [];

afterEach(() => {
  for (const dir of temporales.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/**
 * Copia de las migraciones cortada en `tag`: el diario solo llega hasta la entrada anterior. Drizzle aplica por orden de
 * fecha, así que quitar solo `tag` dejaría aplicarse las migraciones posteriores (0014) antes que ella y la omitiría.
 */
function carpetaSinMigracion(tag: string): string {
  const destino = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "mig-nombres-"));
  temporales.push(destino);
  cpSync(CARPETA, destino, { recursive: true });
  const diario = path.join(destino, "meta", "_journal.json");
  const journal = JSON.parse(readFileSync(diario, "utf8")) as { entries: { tag: string }[] };
  const posicion = journal.entries.findIndex((entrada) => entrada.tag === tag);
  journal.entries = journal.entries.slice(0, posicion);
  writeFileSync(diario, JSON.stringify(journal, null, 2));
  return destino;
}

describe("migración 0013: rango y marca de nombres (aditiva)", () => {
  it("solo añade columnas: no borra, no renombra, no actualiza filas y no añade NOT NULL", () => {
    const sql = readFileSync(path.join(CARPETA, `${TAG}.sql`), "utf8");

    expect(sql).toMatch(/ADD COLUMN/i);
    expect(sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|RENAME|UPDATE|NOT NULL)\b/i);
  });

  it("sobre una base con datos anteriores: añade las columnas, conserva las filas y los heredados quedan sin rango", async () => {
    const client = await openDatabase();
    try {
      await migrateDatabase(client, { migrationsFolder: carpetaSinMigracion(TAG) });
      // Filas anteriores a la migración: SQL directo con las columnas que existen antes de 0013 (el esquema nuevo
      // insertaría también las columnas nuevas, que aún no están en esta base).
      const f = { orgId: randomUUID(), contactId: randomUUID(), conversationId: randomUUID(), canalId: randomUUID() };
      await client.pg.query("insert into organizations (id, name, timezone) values ($1, 'Carpintería de prueba', 'Europe/Madrid')", [f.orgId]);
      await client.pg.query(
        "insert into channels (id, organization_id, provider, display_name, external_account_id, status, capabilities) values ($1, $2, 'simulated', 'Canal de prueba', $3, 'active', '{}'::jsonb)",
        [f.canalId, f.orgId, randomUUID()],
      );
      await client.pg.query("insert into contacts (id, organization_id, display_name) values ($1, $2, 'Ana García')", [f.contactId, f.orgId]);
      await client.pg.query(
        "insert into conversations (id, organization_id, channel_id, contact_id, identity_id, chat_display_name) values ($1, $2, $3, $4, $5, 'Ana chat')",
        [f.conversationId, f.orgId, f.canalId, f.contactId, randomUUID()],
      );

      await migrateDatabase(client, { migrationsFolder: CARPETA });

      const columnas = await client.pg.query<{ table_name: string; column_name: string; is_nullable: string }>(
        `select table_name, column_name, is_nullable from information_schema.columns
         where (table_name, column_name) in (('contacts', 'display_name_rango'), ('contacts', 'display_name_marca'),
           ('conversations', 'chat_display_name_rango'), ('conversations', 'chat_display_name_marca'))`,
      );
      expect(columnas.rows).toHaveLength(4);
      expect(columnas.rows.every((columna) => columna.is_nullable === "YES")).toBe(true);

      const contacto = await client.pg.query("select display_name, display_name_rango, display_name_marca from contacts where id = $1", [f.contactId]);
      expect(contacto.rows[0]).toEqual({ display_name: "Ana García", display_name_rango: null, display_name_marca: null });
      const chat = await client.pg.query(
        "select chat_display_name, chat_display_name_rango, chat_display_name_marca from conversations where id = $1",
        [f.conversationId],
      );
      expect(chat.rows[0]).toEqual({ chat_display_name: "Ana chat", chat_display_name_rango: null, chat_display_name_marca: null });

      // Un pushName (rango 1) sustituye al heredado sin rango; el heredado nunca sustituye a un real con rango.
      const contacts = new DrizzleContactRepository(client.db);
      const ahora = new Date("2026-12-18T10:00:00Z");
      await contacts.upsert({
        id: f.contactId,
        organizationId: f.orgId,
        displayName: "Ana",
        phoneE164: null,
        email: null,
        tags: [],
        stageId: null,
        projectId: null,
        segment: "lead",
        notesPinned: null,
        createdAt: ahora,
        updatedAt: ahora,
        displayNameRango: 1,
        displayNameMarca: 5,
      });
      expect((await contacts.findById(f.contactId, f.orgId))?.displayName).toBe("Ana");
    } finally {
      await client.close();
    }
  });
});
