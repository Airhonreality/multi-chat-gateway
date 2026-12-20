import { describe, expect, it } from "vitest";
import { mapWAMessage, type MapContext } from "../src/history/mapper";
import { CoreHttpError, InfraError } from "../src/protocol";
import { CHANNEL, CONTACT, type Harness, makeHarness, ORG, syncBatch, waMessage } from "./helpers";

/*
 * Medios uniformes (F3, unidad 1, D1). Un solo camino: si el mensaje tiene URL se descarga; si no es posible, se pide
 * el reenvío al teléfono, sin importar la antigüedad. Estados finales: disponible con objeto, o no_disponible con una
 * causa de D1 (telefono_no_responde, telefono_sin_medio, error_descarga_persistente, sin_clave) y un detalle fino.
 */

const MINUTO = 60_000;
const DIA_S = 86_400;
const AHORA_MS = 1_750_000_000_000;
const AHORA_S = 1_750_000_000;

const clave = (id: string) => `${CONTACT}|${id}|msg`;

function httpError(statusCode: number): Error {
  return Object.assign(new Error(`HTTP ${statusCode}`), { output: { statusCode } });
}

/** Imagen del historial, descargable por defecto (url, directPath y mediaKey). */
function imagen(id: string, opciones: { sinUrl?: boolean; seconds?: number; fileLength?: number } = {}) {
  return waMessage({
    id,
    ...(opciones.sinUrl !== undefined ? { sinUrl: opciones.sinUrl } : {}),
    ...(opciones.seconds !== undefined ? { seconds: opciones.seconds } : {}),
    message: { imageMessage: { mimetype: "image/jpeg", fileLength: opciones.fileLength ?? 18 } },
  });
}

/** Respuesta del teléfono sin clave de cifrado (la URL sí viene). */
function respuestaSinClave(id: string) {
  const m = imagen(id);
  delete (m.message!.imageMessage as unknown as Record<string, unknown>).mediaKey;
  return m;
}

/** Respuesta del teléfono con clave pero sin URL ni directPath: no hay de dónde descargar. */
function respuestaSinUrl(id: string) {
  const m = imagen(id);
  const medio = m.message!.imageMessage as unknown as Record<string, unknown>;
  delete medio.url;
  delete medio.directPath;
  return m;
}

function ultimoMedio(h: Harness) {
  const evento = h.core.posted[h.core.posted.length - 1];
  return evento?.content.type === "media" ? evento.content.media : null;
}

function faseDe(h: Harness, id: string) {
  return h.store.itemByKey(clave(id))?.fase ?? null;
}

describe("medios uniformes (D1): un solo camino", () => {
  it("un medio sin URL pide reenvío antes de cerrarse", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [imagen("SIN-URL", { sinUrl: true })] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(["telefono_no_responde", "telefono_sin_medio"]).toContain(ultimoMedio(h)?.unavailableReason);
  });

  it("sin respuesta del teléfono da telefono_no_responde", async () => {
    const h = makeHarness({ config: { responseTimeoutMs: 20 } });
    h.net.downloadMedia.mockRejectedValue(httpError(404));
    h.service.captureSync(syncBatch({ messages: [imagen("SIN-RESPUESTA")] }));
    await h.service.drain();

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "telefono_no_responde" });
  });

  it("ptvMessage con URL es medio", () => {
    const ctx: MapContext = { organizationId: ORG, channelId: CHANNEL, origin: "history", chatName: () => null };
    const r = mapWAMessage(
      waMessage({
        id: "PTV",
        message: { ptvMessage: { mimetype: "video/mp4", fileLength: 1234, url: "https://mmg.test/ptv", directPath: "/v/ptv", mediaKey: "AAAA" } },
      }),
      ctx,
    );

    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.needsMedia).toBe(true);
    expect(r.event.content).toMatchObject({ type: "media", media: { kind: "video", unavailableReason: null } });
  });

  it("demasiado_grande pide reenvío y, si falla, da error_descarga_persistente con detalle demasiado_grande", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [imagen("GRANDE", { fileLength: 2 * 1024 * 1024 })] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "error_descarga_persistente" });
    expect(faseDe(h, "GRANDE")).toMatchObject({
      estado: "no_disponible",
      causa: "error_descarga_persistente",
      detalle: "demasiado_grande",
      reenvioIntentado: true,
    });
  });

  it("sin mediaKey pide reenvío antes de descargar", async () => {
    const h = makeHarness();
    const sinClave = imagen("SIN-CLAVE");
    delete (sinClave.message!.imageMessage as unknown as Record<string, unknown>).mediaKey;
    h.service.captureSync(syncBatch({ messages: [sinClave] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "telefono_no_responde" });
    expect(faseDe(h, "SIN-CLAVE")).toMatchObject({ detalle: "sin_mediakey_en_historial" });
  });

  it("un medio en en_espera_infra más de 60 minutos pasa a pidiendo_reenvio con detalle infra_agotada", async () => {
    const h = makeHarness();
    h.net.isConnected = false;
    h.service.captureSync(syncBatch({ messages: [imagen("INFRA")] }));

    expect(await h.service.processOne(["media"])).toBe("infra");
    expect(faseDe(h, "INFRA")).toMatchObject({ estado: "en_espera_infra" });

    h.advance(61 * MINUTO);
    await h.service.processOne(["media"]);

    expect(faseDe(h, "INFRA")).toMatchObject({ estado: "pidiendo_reenvio", detalle: "infra_agotada" });
    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).not.toHaveBeenCalled();
  });

  it("un medio citado en quotedMessage no genera descarga", async () => {
    const h = makeHarness();
    const respuesta = waMessage({
      id: "RESPUESTA",
      message: {
        extendedTextMessage: {
          text: "de acuerdo",
          contextInfo: {
            stanzaId: "ORIGINAL",
            quotedMessage: { imageMessage: { mimetype: "image/jpeg", fileLength: 18, url: "https://mmg.test/q", directPath: "/q", mediaKey: "AAAA" } },
          },
        },
      },
    });
    h.service.captureSync(syncBatch({ messages: [respuesta] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(h.net.requestPlaceholderResend).not.toHaveBeenCalled();
    expect(h.core.posted.some((e) => e.content.type === "media")).toBe(false);
  });

  it("los reenvíos salen en lotes con cuota: el exceso espera en pidiendo_reenvio sin bloquear otros medios", async () => {
    const h = makeHarness({ config: { resendPerMinute: 2 } });
    h.service.captureSync(
      syncBatch({
        messages: [imagen("SIN-1", { sinUrl: true }), imagen("SIN-2", { sinUrl: true }), imagen("SIN-3", { sinUrl: true }), imagen("CON-URL")],
      }),
    );
    await h.service.drain();

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(2);
    expect(h.store.itemByKey(clave("CON-URL"))?.status).toBe("done");
    expect(h.store.itemByKey(clave("SIN-3"))).toMatchObject({ status: "pending", fase: { estado: "pidiendo_reenvio" } });

    h.advance(MINUTO + 1);
    await h.service.drain();

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(3);
    expect(h.store.itemByKey(clave("SIN-3"))?.status).toBe("done");
  });

  it("un medio pidiendo_reenvio más de 60 minutos sin salir pasa a error_descarga_persistente con cola_reenvio_agotada", async () => {
    const h = makeHarness();
    h.net.isConnected = false;
    h.service.captureSync(syncBatch({ messages: [imagen("ATASCADO")] }));

    await h.service.processOne(["media"]);
    expect(faseDe(h, "ATASCADO")).toMatchObject({ estado: "en_espera_infra" });

    h.advance(61 * MINUTO);
    await h.service.processOne(["media"]);
    expect(faseDe(h, "ATASCADO")).toMatchObject({ estado: "pidiendo_reenvio", detalle: "infra_agotada" });

    h.advance(61 * MINUTO);
    await h.service.processOne(["media"]);

    expect(faseDe(h, "ATASCADO")).toMatchObject({
      estado: "no_disponible",
      causa: "error_descarga_persistente",
      detalle: "cola_reenvio_agotada",
    });
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "error_descarga_persistente" });
    expect(h.net.requestPlaceholderResend).not.toHaveBeenCalled();
  });

  it("tres reconexiones sin descarga pasan el medio a pidiendo_reenvio con infra_agotada", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(new InfraError("infraestructura: descarga interrumpida"));
    h.service.captureSync(syncBatch({ messages: [imagen("RECONEXIONES")] }));

    for (let ciclo = 1; ciclo <= 3; ciclo += 1) {
      h.net.isConnected = false;
      expect(await h.service.processOne(["media"])).toBe("infra");
      h.advance(2 * MINUTO);
      h.net.isConnected = true;
      await h.service.processOne(["media"]);
      h.advance(2 * MINUTO);
    }

    expect(h.net.downloadMedia).toHaveBeenCalledTimes(2);
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(faseDe(h, "RECONEXIONES")).toMatchObject({
      estado: "no_disponible",
      causa: "telefono_no_responde",
      detalle: "infra_agotada",
    });
  });

  it("tope de infraestructura tras un reenvío ya pedido cierra con error_descarga_persistente y no pide otro", async () => {
    const h = makeHarness();
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      h.service.captureRealtime(imagen("TOPE-TRAS-REENVIO"));
    });
    h.net.downloadMedia.mockRejectedValue(new InfraError("infraestructura: descarga interrumpida"));
    h.service.captureSync(syncBatch({ messages: [imagen("TOPE-TRAS-REENVIO", { sinUrl: true })] }));

    // Un reenvío (sin URL en el historial), la versión del teléfono se descarga y cae en infraestructura tres veces.
    for (let ciclo = 0; ciclo < 4; ciclo += 1) {
      await h.service.processOne(["media"]);
      h.advance(2 * MINUTO);
    }

    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(h.net.downloadMedia).toHaveBeenCalledTimes(3);
    expect(faseDe(h, "TOPE-TRAS-REENVIO")).toMatchObject({
      estado: "no_disponible",
      causa: "error_descarga_persistente",
      detalle: "infra_agotada",
      reenvioIntentado: true,
    });
  });

  it("un núcleo que rechaza para siempre la publicación final agota los intentos y queda dead (no bucle)", async () => {
    const h = makeHarness();
    h.core.postHistory.mockRejectedValue(new CoreHttpError(400, "POST", "/api/webhooks/baileys-gateway"));
    h.service.captureSync(syncBatch({ messages: [imagen("RECHAZO", { sinUrl: true })] }));

    for (let turno = 0; turno < 8; turno += 1) {
      await h.service.processOne(["media"]);
      h.advance(60_000);
    }

    expect(h.store.queueCounts().dead).toBe(1);
    expect(h.store.queueCounts().pending).toBe(0);
  });

  it("respuesta del reenvío sin clave de cifrado da sin_clave", async () => {
    const h = makeHarness();
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      h.service.captureRealtime(respuestaSinClave("SIN-CLAVE-RESP"));
    });
    h.service.captureSync(syncBatch({ messages: [imagen("SIN-CLAVE-RESP", { sinUrl: true })] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "sin_clave" });
    expect(faseDe(h, "SIN-CLAVE-RESP")).toMatchObject({ causa: "sin_clave", detalle: "sin_url_en_historial" });
  });

  it("respuesta del reenvío sin URL da telefono_sin_medio", async () => {
    const h = makeHarness();
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      h.service.captureRealtime(respuestaSinUrl("SIN-URL-RESP"));
    });
    h.service.captureSync(syncBatch({ messages: [imagen("SIN-URL-RESP", { sinUrl: true })] }));
    await h.service.drain();

    expect(h.net.downloadMedia).not.toHaveBeenCalled();
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "telefono_sin_medio" });
  });

  it("un medio expirado tras el reenvío da telefono_sin_medio con detalle expirado_tras_reenvio", async () => {
    const h = makeHarness();
    h.net.downloadMedia.mockRejectedValue(httpError(410));
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      h.service.captureRealtime(imagen("EXPIRADO"));
    });
    h.service.captureSync(syncBatch({ messages: [imagen("EXPIRADO")] }));
    await h.service.drain();

    expect(h.net.downloadMedia).toHaveBeenCalledTimes(2);
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(ultimoMedio(h)).toMatchObject({ objectKey: null, unavailableReason: "telefono_sin_medio" });
    expect(faseDe(h, "EXPIRADO")).toMatchObject({
      estado: "no_disponible",
      causa: "telefono_sin_medio",
      detalle: "expirado_tras_reenvio",
    });
  });

  it("un medio fuera de la ventana de retención pide reenvío y, con la versión del teléfono, se descarga", async () => {
    const h = makeHarness();
    h.net.requestPlaceholderResend.mockImplementation(async () => {
      h.service.captureRealtime(imagen("ANTIGUO-OK"));
    });
    h.service.captureSync(syncBatch({ messages: [imagen("ANTIGUO-OK", { seconds: AHORA_S - 90 * DIA_S })] }));
    await h.service.drain();

    expect(h.net.downloadMedia).toHaveBeenCalledTimes(1);
    expect(h.net.requestPlaceholderResend).toHaveBeenCalledTimes(1);
    expect(ultimoMedio(h)).toMatchObject({ unavailableReason: null, objectKey: expect.any(String) });
  });

  it("contadores de medios: reencolar un medio no duplica mediaUnavailable ni messagesImported", async () => {
    const h = makeHarness();
    h.service.captureSync(syncBatch({ messages: [imagen("CONTADO", { sinUrl: true })] }));
    await h.service.drain();
    expect(h.service.progress()).toMatchObject({ mediaUnavailable: 1, messagesImported: 1 });

    expect(h.store.requeueMediaDoneFrom(0, AHORA_MS)).toBe(1);
    await h.service.drain();

    expect(h.service.progress()).toMatchObject({ mediaUnavailable: 1, messagesImported: 1 });
  });
});
