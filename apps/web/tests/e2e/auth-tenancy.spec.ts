import { expect, test } from "@playwright/test";
import { bootMock, CONVERSATIONS, ORG_CARPINTERIA, ORG_FUNDACION, type MockContainer } from "@agency/mock";
import { conversationInOrganization } from "../../src/lib/auth/tenancy";
import { E2E_SERVERS } from "./helpers";

/* E12 · hallazgo C: el stream de realtime solo entrega canales de la organización de la sesión.
   Las dos organizaciones salen de los fixtures de @agency/mock. La organización de Fundación no
   tiene conversaciones sembradas, así que el caso "otra organización" se prueba con una
   conversación real de Carpintería consultada con el id de Fundación. */

const NOT_IN_FIXTURES = "ffffffff-ffff-4fff-8fff-ffffffffffff";
const BASE = E2E_SERVERS.base;

let container: MockContainer;

test.beforeAll(async () => {
  container = await bootMock({
    env: { DATA_MODE: "mock", NODE_ENV: "test", CHANNEL_MODE: "simulated", APP_URL: "http://localhost:3000" },
    scenario: undefined,
  });
});

test.describe("E12 · aislamiento de canales por organización", () => {
  test("conversación de la propia organización: permitida", async () => {
    const own = CONVERSATIONS[0]!;
    expect(own.organizationId).toBe(ORG_CARPINTERIA.id);
    expect(await conversationInOrganization(container.conversations, own.id, ORG_CARPINTERIA.id)).toBe(true);
  });

  test("conversación de Carpintería consultada desde Fundación: denegada", async () => {
    const own = CONVERSATIONS[0]!;
    expect(ORG_FUNDACION.id).not.toBe(ORG_CARPINTERIA.id);
    expect(await conversationInOrganization(container.conversations, own.id, ORG_FUNDACION.id)).toBe(false);
  });

  test("id inexistente: denegada igual que una de otra organización", async () => {
    expect(await conversationInOrganization(container.conversations, NOT_IN_FIXTURES, ORG_CARPINTERIA.id)).toBe(false);
  });

  test("HTTP: canal inexistente o ajeno responde 403 CHANNEL_FORBIDDEN", async ({ request }) => {
    const res = await request.get(`${BASE}/api/realtime/stream?channel=conv:${NOT_IN_FIXTURES}`);
    expect(res.status()).toBe(403);
    expect((await res.json()).error.code).toBe("CHANNEL_FORBIDDEN");
  });

  test("HTTP: canal mal formado sigue siendo 400 (validación antes de la comprobación)", async ({ request }) => {
    const res = await request.get(`${BASE}/api/realtime/stream?channel=org:x`);
    expect(res.status()).toBe(400);
  });
});
