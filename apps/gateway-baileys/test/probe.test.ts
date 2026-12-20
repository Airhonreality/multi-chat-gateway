import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseProbeRequest, probeCursorKey, takeProbeCommand, type ProbeRequest } from "../src/history/probe";
import { CONTACT, makeHarness, silentLogger, syncBatch, waMessage, BASE_SEGUNDOS_PRUEBA } from "./helpers";

const LID = "280293961420929@lid";

function httpError(statusCode: number): Error {
  return Object.assign(new Error(`Bad response ${statusCode}`), { output: { statusCode } });
}

function probeOf(overrides: Partial<ProbeRequest> = {}): ProbeRequest {
  return { id: "p-1", jid: LID, cursorKey: "CUR-1", cursorFromMe: false, cursorTs: 1_700_000_123, limit: 20, ...overrides };
}

/** Simula la respuesta de WhatsApp: llega después de que la petición haya devuelto su sessionId. */
function answerWith(h: ReturnType<typeof makeHarness>, sessionId: string, messages: ReturnType<typeof waMessage>[]) {
  h.net.fetchOlder.mockImplementation(async () => {
    setTimeout(() => h.service.captureSync(syncBatch({ messages, onDemandSessionId: sessionId })), 0);
    return sessionId;
  });
}

describe("sonda de historial: petición", () => {
  it("construye UNA petición ON_DEMAND con el JID y el cursor dados, con el cursor en segundos", async () => {
    const h = makeHarness();
    answerWith(h, "sess-1", [waMessage({ id: "R1", jid: LID, seconds: 1_699_990_000 })]);

    expect(h.service.requestProbe(probeOf())).toBe(true);
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.net.fetchOlder.mock.calls[0]).toEqual([{ remoteJid: LID, fromMe: false, id: "CUR-1" }, 1_700_000_123, 20]);
  });

  it("el cursor sale en segundos tal cual: nunca se multiplica por 1000", () => {
    const req = probeOf({ cursorTs: 1_784_986_926 });
    expect(probeCursorKey(req)).toEqual({ remoteJid: LID, fromMe: false, id: "CUR-1" });
    // El timestamp no forma parte de la clave; se pasa aparte, en segundos (ver probeStep).
    expect(parseProbeRequest({ ...req }).cursorTs).toBe(1_784_986_926);
  });

  it("encolar dos veces la misma sonda no crea otra petición", async () => {
    const h = makeHarness();
    expect(h.service.requestProbe(probeOf())).toBe(true);
    expect(h.service.requestProbe(probeOf())).toBe(false);
  });
});

describe("sonda de historial: emparejamiento y cursor real", () => {
  it("la respuesta se empareja por sessionId: con otro sessionId la sonda termina sin resolver y sin reintentar", async () => {
    const h = makeHarness();
    h.service.requestProbe(probeOf());
    // Respuesta con otro sessionId (llega durante la espera): no resuelve la sonda.
    h.net.fetchOlder.mockImplementation(async () => {
      setTimeout(() => h.service.captureSync(syncBatch({ messages: [], onDemandSessionId: "sess-OTRA" })), 0);
      return "sess-A";
    });
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.service.progress().queuePending).toBe(0);
    expect(h.service.progress().queueDead).toBe(0);
  });

  it("el cursor real del chat y su estado no cambian; los mensajes de la sonda no se importan", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [waMessage({ id: "REAL", seconds: BASE_SEGUNDOS_PRUEBA + 1000, message: { conversation: "hola" } })] }));
    const before = h.store.getChat(CONTACT);
    expect(before?.oldestTs).toBe(BASE_SEGUNDOS_PRUEBA + 1000);

    answerWith(h, "sess-9", [waMessage({ id: "OLD", seconds: BASE_SEGUNDOS_PRUEBA + 500, message: { conversation: "antiguo" } })]);
    h.service.requestProbe(probeOf({ id: "p-cursor", jid: CONTACT, cursorKey: "REAL", cursorTs: BASE_SEGUNDOS_PRUEBA + 1000 }));
    await h.service.drain();

    expect(h.store.getChat(CONTACT)).toEqual(before);
    expect(h.core.posted.map((e) => e.providerMessageId)).toEqual(["REAL"]);
    expect(h.store.counter("messages_imported")).toBe(1);
  });

  it("sin respuesta a tiempo: la sonda termina una sola vez (sin reintento)", async () => {
    const h = makeHarness();
    h.net.fetchOlder.mockImplementation(async () => "sess-mudo");
    h.service.requestProbe(probeOf());
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.service.progress().queuePending).toBe(0);
  });
});

describe("sonda de historial: guardas", () => {
  it("un 429 de WhatsApp pausa el gateway y la sonda no se reintenta", async () => {
    const h = makeHarness();
    h.net.fetchOlder.mockImplementation(async () => {
      throw httpError(429);
    });
    h.service.requestProbe(probeOf());
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.service.status()).toMatchObject({ paused: true, auto: true });
    expect(h.service.status().reason).toContain("429");
  });

  it("un error de red en la petición termina la sonda sin reintentar", async () => {
    const h = makeHarness();
    h.net.fetchOlder.mockImplementation(async () => {
      throw new Error("socket cerrado");
    });
    h.service.requestProbe(probeOf());
    await h.service.drain();

    expect(h.net.fetchOlder).toHaveBeenCalledTimes(1);
    expect(h.service.progress().queueDead).toBe(0);
    expect(h.service.progress().queuePending).toBe(0);
  });
});

describe("sonda de historial: validación y fichero de comandos", () => {
  it("rechaza JID que no es @lid ni número, cursores en milisegundos y límites fuera de 1–50", () => {
    expect(() => parseProbeRequest({ ...probeOf(), jid: "120363000000000000@g.us" })).toThrow(/jid/);
    expect(() => parseProbeRequest({ ...probeOf(), cursorTs: 1_700_000_123_000 })).toThrow(/milisegundos/);
    expect(() => parseProbeRequest({ ...probeOf(), limit: 0 })).toThrow(/limit/);
    expect(() => parseProbeRequest({ ...probeOf(), limit: 51 })).toThrow(/limit/);
    expect(() => parseProbeRequest({ ...probeOf(), id: "../x" })).toThrow(/id/);
    expect(() => parseProbeRequest({ ...probeOf(), cursorFromMe: "no" })).toThrow(/cursorFromMe/);
    expect(parseProbeRequest(probeOf({ jid: CONTACT }))).toMatchObject({ jid: CONTACT, limit: 20 });
  });

  it("takeProbeCommand encola el fichero válido, lo consume y descarta el no válido", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "probe-test-"));
    try {
      const file = path.join(dir, "history-probe.json");
      const queued: ProbeRequest[] = [];
      const requestProbe = (r: ProbeRequest) => {
        queued.push(r);
        return true;
      };

      // Sin fichero: no hace nada.
      await takeProbeCommand(file, requestProbe, silentLogger());
      expect(queued).toHaveLength(0);

      writeFileSync(file, JSON.stringify(probeOf()));
      await takeProbeCommand(file, requestProbe, silentLogger());
      expect(queued).toEqual([probeOf()]);
      expect(existsSync(file)).toBe(false);
      expect(existsSync(`${file}.taken`)).toBe(false);

      writeFileSync(file, "{ no es json");
      await takeProbeCommand(file, requestProbe, silentLogger());
      expect(queued).toHaveLength(1);
      expect(existsSync(file)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
