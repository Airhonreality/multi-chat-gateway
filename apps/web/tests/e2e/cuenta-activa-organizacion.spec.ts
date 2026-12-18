import { expect, test } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { InstanceRepository, migrateDatabase, openDatabase, organizations, type DbClient } from "@agency/db";
import { leerNombreSeguro } from "../../src/lib/auth/cuenta-activa";
import { nombreDeOrganizacion } from "../../src/lib/auth/organizacion-activa";

/* Bloque de cuenta activa · nombre de la organización. Base PGlite con todas las migraciones (RLS
   activo). La lectura usa el mismo repositorio que el contenedor live (InstanceRepository.getOrganization,
   con contexto de tenant), así que aquí se prueba la ruta real que usa el layout. */

let fixture: Promise<DbClient> | null = null;

function base(): Promise<DbClient> {
  fixture ??= (async () => {
    const db = await openDatabase();
    await migrateDatabase(db.db);
    return db;
  })();
  return fixture;
}

test.describe("cuenta activa · nombre de la organización", () => {
  test("lee el nombre de la organización de la sesión con el contexto de tenant", async () => {
    const db = await base();
    const id = randomUUID();
    await db.db.insert(organizations).values({ id, name: "Carpintería Robles (prueba)" });

    expect(await nombreDeOrganizacion(new InstanceRepository(db.db), id)).toBe("Carpintería Robles (prueba)");
  });

  test("organización que no existe: null (el bloque mostrará el id)", async () => {
    const db = await base();

    expect(await nombreDeOrganizacion(new InstanceRepository(db.db), randomUUID())).toBeNull();
  });

  test("base que falla: la lectura no rompe la página y el nombre queda null", async () => {
    const roto = {
      getOrganization: async (): Promise<never> => {
        throw new Error("base no disponible");
      },
    };

    await expect(leerNombreSeguro(() => nombreDeOrganizacion(roto, randomUUID()))).resolves.toBeNull();
  });
});
