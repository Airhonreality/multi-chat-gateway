import type { Logger } from "pino";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HistoryEventV2 } from "@agency/contracts";
import { CoreClient, InfraError } from "../src/protocol";
import { HistoryService } from "../src/history/service";
import { HistoryStore } from "../src/history/store";
import {
  BASE_SEGUNDOS_PRUEBA,
  CHANNEL,
  CONTACT,
  ORG,
  TEST_CONFIG,
  fakeLogger,
  fakeNet,
  fakeUploader,
  makeHarness,
  syncBatch,
  waMessage,
} from "./helpers";

/*
 * Arnés de fallos de infraestructura (D104): el núcleo está caído durante 60 s de tiempo simulado y el gateway sigue
 * recibiendo mensajes. Se usa el cliente HTTP real (CoreClient) con el fetch simulado, así cada POST que sale queda
 * contado por ruta. Dos modos:
 *  - red: el fetch rechaza al instante ("fetch failed"), como un núcleo apagado.
 *  - timeout: cada petición cuelga 30 s y rechaza con TimeoutError, como el tiempo límite del cliente.
 *
 * Se cuentan los POST por ruta (reintentos de red) y los avisos del log. Las cifras se imprimen con la etiqueta ARNES.
 */

const DURACION_MS = 60_000;
const PASO_MS = 1_000;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

interface Medicion {
  intentos: Record<string, number>;
  avisos: Record<string, number>;
}

/** Núcleo caído: todo POST falla. El modo decide si falla al instante o tras el tiempo límite. */
function nucleoCaido(modo: "red" | "timeout", medicion: Medicion): void {
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string) => {
      const ruta = new URL(url).pathname;
      medicion.intentos[ruta] = (medicion.intentos[ruta] ?? 0) + 1;
      if (modo === "red") return Promise.reject(new TypeError("fetch failed"));
      return new Promise<Response>((_, reject) => {
        setTimeout(() => reject(Object.assign(new Error("tiempo límite"), { name: "TimeoutError" })), 30_000);
      });
    }),
  );
}

function servicioCon(modo: "red" | "timeout") {
  const medicion: Medicion = { intentos: {}, avisos: {} };
  nucleoCaido(modo, medicion);
  const logger = fakeLogger();
  const store = new HistoryStore(":memory:");
  const service = new HistoryService({
    store,
    core: new CoreClient("http://nucleo.test", "gw-arnes", "secreto"),
    net: fakeNet(),
    uploader: fakeUploader(),
    config: { ...TEST_CONFIG, maxAttempts: 5 },
    organizationId: ORG,
    channelId: CHANNEL,
    logger: logger as unknown as Logger,
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    random: () => 0.5,
    progressIntervalMs: 15_000,
  });
  return { service, store, medicion, logger };
}

const jid = (i: number) => `5215530${String(i).padStart(6, "0")}@s.whatsapp.net`;

/** Un lote de mensajes nuevos de 20 chats (cada chat aparece en la lista para tener estado). */
function lote(desde: number, cuantos: number) {
  const messages = Array.from({ length: cuantos }, (_, k) => {
    const n = desde + k;
    return waMessage({ id: `ARNES-${n}`, jid: jid(n % 20), seconds: BASE_SEGUNDOS_PRUEBA + n, message: { conversation: "hola" } });
  });
  const chats = Array.from({ length: 20 }, (_, i) => ({ id: jid(i), name: `Chat ${i}` }));
  return syncBatch({ messages, chats });
}

/** Ejecuta 60 s simulados de sincronización con el núcleo caído y devuelve las cifras. */
async function medirCaida(modo: "red" | "timeout") {
  vi.useFakeTimers({ now: new Date("2026-12-22T10:00:00.000Z") });
  const { service, store, medicion, logger } = servicioCon(modo);
  service.captureSync(lote(0, 200));
  service.start();
  // Fin de recorrido de un chat (el cambio de estado que hace cerrarRecorrido): cada segundo cambia el estado de uno.
  const cambiarEstado = (chatJid: string, estado: "complete" | "partial") =>
    (service as unknown as { markChatState(j: string, e: "complete" | "partial", m: string): void }).markChatState(
      chatJid,
      estado,
      estado === "complete" ? "completo_segun_whatsapp" : "sin_ancla_valida",
    );
  for (let t = 0; t < DURACION_MS; t += PASO_MS) {
    await vi.advanceTimersByTimeAsync(PASO_MS);
    // Un mensaje nuevo por segundo: el flujo de sincronización sigue llegando mientras el núcleo está caído.
    service.captureSync(lote(200 + t, 1));
    cambiarEstado(jid((t / PASO_MS) % 20), t % 2 === 0 ? "complete" : "partial");
  }
  service.stop();
  const aviso = (evento: string) => logger.warn.mock.calls.filter((c) => c[1] === evento).length;
  const cifras = {
    modo,
    intentosEventos: medicion.intentos["/api/gateway/events"] ?? 0,
    intentosProgreso: medicion.intentos["/api/gateway/history/progress"] ?? 0,
    intentosEstadosChat: medicion.intentos["/api/gateway/history/chat-state"] ?? 0,
    intentosEstadosWa: medicion.intentos["/api/gateway/chat-states"] ?? 0,
    avisosInfraRetry: aviso("history.infra_retry"),
    avisosLaneBackoff: aviso("history.lane_backoff"),
    avisosProgresoFallido: aviso("history.progress_post_failed"),
    avisosEstadosFallidos: aviso("history.chat_state_post_failed"),
    avisosEstadosWaFallidos: aviso("history.chat_state.push_failed"),
    filasSinIntentar: store.queueCounts().pending,
    filasMuertas: store.queueCounts().dead,
  };
  // Escritura directa: la consola de vitest no muestra estas líneas en este entorno.
  process.stdout.write(`ARNES ${JSON.stringify(cifras)}\n`);
  return cifras;
}

describe("arnés de fallos de infraestructura: 60 s con el núcleo caído", () => {
  it("cifras con el núcleo rechazando al instante", async () => {
    const c = await medirCaida("red");
    // Antes (e7000d2): 74 POST al núcleo y 600 avisos de reintento en 60 s. Después: 14 POST y 6 avisos.
    const posts = c.intentosEventos + c.intentosProgreso + c.intentosEstadosChat + c.intentosEstadosWa;
    expect(posts).toBeLessThanOrEqual(20);
    expect(c.intentosProgreso).toBeLessThanOrEqual(6);
    expect(c.avisosInfraRetry).toBeLessThanOrEqual(6);
    expect(c.avisosProgresoFallido).toBeLessThanOrEqual(6);
    // Ningún elemento se pierde ni pasa a muerto por infraestructura (D103).
    expect(c.filasMuertas).toBe(0);
    expect(c.filasSinIntentar).toBeGreaterThan(0);
  });

  it("cifras con el núcleo colgado hasta el tiempo límite", async () => {
    const c = await medirCaida("timeout");
    // Antes: 6 POST y 100 avisos en 60 s. Después: se mantiene en pocos POST y un aviso por ventana.
    const posts = c.intentosEventos + c.intentosProgreso + c.intentosEstadosChat + c.intentosEstadosWa;
    expect(posts).toBeLessThanOrEqual(8);
    expect(c.avisosInfraRetry).toBeLessThanOrEqual(2);
    expect(c.filasMuertas).toBe(0);
    expect(c.filasSinIntentar).toBeGreaterThan(0);
  });
});

/*
 * Un elemento de la cola con la infraestructura caída: reintenta en ventanas crecientes (1 s, 2 s, 4 s…), no gasta
 * intentos (maxAttempts 2 no lo pasa a muerto) y se importa cuando vuelve el núcleo. Tras el éxito, la siguiente caída
 * vuelve a empezar en 1 s.
 */
describe("elemento de la cola con infraestructura caída", () => {
  it("reintenta en ventanas crecientes, sin morir por intentos, y reinicia la espera tras el éxito", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger, config: { maxAttempts: 2 } });
    h.core.postHistory.mockRejectedValue(new InfraError("red caída"));
    h.service.captureSync(lote(0, 1));
    const intentos: number[] = [];
    const llamadasAntes = () => h.core.postHistory.mock.calls.length;
    let previas = llamadasAntes();
    const intentar = async (t: number) => {
      await h.service.processOne(["message"]);
      if (llamadasAntes() > previas) intentos.push(t);
      previas = llamadasAntes();
    };
    await intentar(0);
    for (let t = 100; t < 60_000; t += 100) {
      h.advance(100);
      await intentar(t);
    }
    // Intentos a 0, 1, 3, 7, 15 y 31 s: cada espera dobla la anterior.
    expect(intentos).toEqual([0, 1_000, 3_000, 7_000, 15_000, 31_000]);
    expect(logger.warn.mock.calls.filter((c) => c[1] === "history.infra_retry")).toHaveLength(6);
    expect(h.store.queueCounts().dead).toBe(0);

    // El núcleo vuelve: el elemento se importa en su siguiente intento (63 s).
    h.core.postHistory.mockImplementation(async (event: HistoryEventV2) => {
      h.core.posted.push(event);
    });
    for (let t = 60_000; t <= 63_000; t += 100) {
      h.advance(100);
      await h.service.processOne(["message"]);
    }
    expect(h.core.posted).toHaveLength(1);
    expect(h.store.queueCounts().pending + h.store.queueCounts().running).toBe(0);

    // Tras el éxito, una nueva caída empieza otra vez en 1 s, no en la espera acumulada.
    h.core.postHistory.mockRejectedValue(new InfraError("red caída"));
    h.service.captureSync(lote(1, 1));
    const inicio = h.core.postHistory.mock.calls.length;
    await h.service.processOne(["message"]);
    h.advance(1_000);
    await h.service.processOne(["message"]);
    expect(h.core.postHistory.mock.calls.length - inicio).toBe(2);
  });
});

/*
 * Chat que cierra sin ancla válida: estado legítimo (DP6), no un fallo. Se cuenta en el almacén y se registra en debug.
 */
describe("chat sin ancla válida al cerrar el recorrido", () => {
  it("se cuenta y se registra en nivel debug, sin aviso en info", async () => {
    const logger = fakeLogger();
    const h = makeHarness({ logger });
    const AHORA_S = 1_750_000_000;
    h.service.captureRealtime(waMessage({ id: "PROPIO-ARNES", fromMe: true, seconds: AHORA_S - 60, message: { conversation: "yo" } }));
    h.net.fetchOlder.mockImplementation(async () => {
      const sid = "sid-vacio-arnes";
      setImmediate(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: sid })));
      return sid;
    });
    await h.service.drain();
    expect(h.store.getChat(CONTACT)).toMatchObject({ state: "partial", motivo: "sin_ancla_valida" });
    expect(h.store.counter("chat_sin_ancla_valida")).toBe(1);
    expect(logger.info.mock.calls.some((c) => c[1] === "history.chat_partial_sin_ancla")).toBe(false);
    expect(logger.debug.mock.calls.some((c) => c[1] === "history.chat_partial_sin_ancla")).toBe(true);
  });
});
