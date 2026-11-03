import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import * as schema from "./schema";

let db: ReturnType<typeof drizzle> | null = null;
let pg: PGlite | null = null;

export function getDb(): ReturnType<typeof drizzle> {
  if (!db) {
    pg = new PGlite("file://./.pglite");
    db = drizzle(pg, { schema });
  }
  return db;
}

export function getPg(): PGlite | null {
  return pg;
}

export async function closeDb(): Promise<void> {
  if (pg) {
    await pg.close();
    pg = null;
    db = null;
  }
}
