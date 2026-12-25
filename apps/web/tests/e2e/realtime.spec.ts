import { expect, test } from "@playwright/test";
import { E2E_SERVERS } from "./helpers";

/* E6: entrada simulada en vivo, reenvío idempotente y recuperación del stream por seq. */

const BASE = E2E_SERVERS.base;

interface SimulateResponse {
  accepted: boolean;
  providerEventId: string;
  messageId: string | null;
  seq: number | null;
  processingMs: number;
}

async function inboxView(request: import("@playwright/test").APIRequestContext) {
  const res = await request.get(`${BASE}/api/inbox`);
  const json = (await res.json()) as {
    view: { activeConversationId: string | null; conversations: Array<{ id: string; contactName: string }> };
  };
  return json.view;
}

async function simulate(
  request: import("@playwright/test").APIRequestContext,
  conversationId: string,
  text: string,
  providerEventId?: string,
): Promise<SimulateResponse> {
  const res = await request.post(`${BASE}/api/realtime/simulate-inbound`, {
    data: { conversationId, text, ...(providerEventId ? { providerEventId } : {}) },
  });
  expect(res.status()).toBe(200);
  return (await res.json()) as SimulateResponse;
}

/**
 * Lee un stream SSE real por HTTP y devuelve los `message.created` recibidos. Se detiene al
 * cumplirse `until` o cuando se aborta (corte de red simulado). `onSeq` avisa de cada evento.
 */
async function readStream(
  channel: string,
  since: number,
  until: (seqs: number[]) => boolean,
  abort: AbortController,
  onSeq?: (seqs: number[]) => void,
): Promise<number[]> {
  const seqs: number[] = [];
  const url = `${BASE}/api/realtime/stream?channel=${encodeURIComponent(channel)}&since=${since}`;
  const res = await fetch(url, { signal: abort.signal, headers: { accept: "text/event-stream" } });
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (!until(seqs)) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf("\n\n");
      while (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.includes("event: message.created")) {
          const data = frame.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
          seqs.push((JSON.parse(data) as { seq: number }).seq);
          onSeq?.(seqs);
        }
        end = buffer.indexOf("\n\n");
      }
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    abort.abort();
  }
  return seqs;
}

/** Id fijo de la conversación de Lucía Martínez en los fixtures (ver packages/mock/src/fixtures.ts). */
const LUCIA = { name: "Lucía Martínez", id: "e0000000-0000-4000-8000-000000000001" };

/**
 * Abre la conversación de Lucía desde la bandeja y espera a que su stream esté conectado.
 * No depende de la conversación activa: las simulaciones de otras pruebas reordenan la lista.
 */
async function openLucia(page: import("@playwright/test").Page): Promise<void> {
  await page.goto(`${BASE}/inbox`);
  const heading = page.getByRole("main").getByRole("heading", { name: LUCIA.name, level: 2 });
  if (!(await heading.isVisible())) {
    const streamReady = page.waitForResponse((r) => r.url().includes(`channel=conv:${LUCIA.id}`));
    await page.getByRole("button", { name: new RegExp(`^${LUCIA.name}`) }).first().click();
    await streamReady;
  }
  await expect(heading).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-realtime", "open");
}

test.describe("E6 · realtime y jobs", () => {
  test("un mensaje entrante simulado aparece en la bandeja en menos de un segundo", async ({ page, request }) => {
    await openLucia(page);
    const conversationId = LUCIA.id;
    const text = `Entrante en vivo ${Date.now()}`;

    // Calentamiento: la primera llamada a la ruta compila el módulo en next dev y no se mide.
    await simulate(request, conversationId, `Calentamiento ${Date.now()}`);

    // El límite de 1 s mide solo la espera de la interfaz, desde que llega la respuesta del POST. El POST
    // no entra: en next dev su tiempo depende de la compilación y de la carga de los 11 servidores.
    const sent = await simulate(request, conversationId, text);
    expect(sent.messageId).not.toBeNull();
    const started = Date.now();
    await expect(page.getByTestId("message-list").getByText(text)).toBeVisible({ timeout: 1_000 });
    expect(Date.now() - started).toBeLessThan(1_000);
  });

  test("el mismo evento reenviado produce un solo mensaje en la bandeja", async ({ page, request }) => {
    await openLucia(page);
    const conversationId = LUCIA.id;
    const text = `Reenvío ${Date.now()}`;
    const providerEventId = `wamid.e2e.${Date.now()}`;

    await simulate(request, conversationId, `Calentamiento ${Date.now()}`);
    const first = await simulate(request, conversationId, text, providerEventId);
    const second = await simulate(request, conversationId, text, providerEventId);
    // El duplicado devuelve el mensaje ya creado: mismo id y seq, ningún mensaje nuevo.
    expect(first.messageId).not.toBeNull();
    expect(second.messageId).toBe(first.messageId);
    expect(second.seq).toBe(first.seq);

    await expect(page.getByTestId("message-list").getByText(text)).toBeVisible({ timeout: 1_000 });
    await page.waitForTimeout(300);
    await expect(page.getByTestId("message-list").getByText(text)).toHaveCount(1);
  });

  test("un corte del stream se recupera por seq: sin huecos ni duplicados", async ({ request }) => {
    // Carlos Ruiz está en modo humano y no lo usa ninguna otra prueba del servidor base. Así el stream
    // solo trae los mensajes de esta prueba (sin respuestas de la IA). La lista se ordena por actividad,
    // por eso no se elige por índice.
    const view = await inboxView(request);
    const conversationId = view.conversations.find((c) => c.contactName === "Carlos Ruiz")?.id;
    if (!conversationId) throw new Error("no hay conversación de Carlos Ruiz en la bandeja de prueba");
    const channel = `conv:${conversationId}`;

    // A se publica antes de conectar: la primera conexión lo recibe por replay (since = seq - 1).
    const a = await simulate(request, conversationId, "Corte A");
    expect(a.seq).not.toBeNull();

    // Primera conexión en vivo: B y C llegan por la conexión abierta, después de A.
    const firstAbort = new AbortController();
    let seenFirst!: () => void;
    const firstSeen = new Promise<void>((resolve) => (seenFirst = resolve));
    const firstRead = readStream(channel, a.seq! - 1, (seqs) => seqs.length >= 3, firstAbort, (seqs) => {
      if (seqs.length === 1) seenFirst();
    });
    await firstSeen;
    const b = await simulate(request, conversationId, "Corte B");
    const c = await simulate(request, conversationId, "Corte C");
    const firstSeqs = await firstRead;
    expect(firstSeqs).toEqual([a.seq, b.seq, c.seq]);

    // Corte: mientras no hay conexión llegan D y E.
    const d = await simulate(request, conversationId, "Corte D");
    const e = await simulate(request, conversationId, "Corte E");

    // Reconexión con since = último seq recibido: llegan D y E, sin repetir A, B ni C.
    const last = firstSeqs.at(-1)!;
    const secondAbort = new AbortController();
    const secondSeqs = await readStream(channel, last, (seqs) => seqs.length >= 2, secondAbort);
    expect(secondSeqs).toEqual([d.seq, e.seq]);

    const all = [...firstSeqs, ...secondSeqs];
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual([a.seq, b.seq, c.seq, d.seq, e.seq]);
  });

  test("parámetros inválidos del stream se rechazan", async ({ request }) => {
    const badChannel = await request.get(`${BASE}/api/realtime/stream?channel=org:x`);
    expect(badChannel.status()).toBe(400);
    const badSince = await request.get(
      `${BASE}/api/realtime/stream?channel=conv:10000000-0000-4000-8000-000000000001&since=-1`,
    );
    expect(badSince.status()).toBe(400);
  });
});
