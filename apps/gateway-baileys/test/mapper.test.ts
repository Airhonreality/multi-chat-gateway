import { WAMessageStubType } from "@whiskeysockets/baileys";
import { describe, expect, it } from "vitest";
import { HistoryEventV2 } from "@agency/contracts";
import { mapWAMessage, type MapContext, type MapResult } from "../src/history/mapper";
import { CHANNEL, CONTACT, GROUP, ORG, waMessage } from "./helpers";

const ctx: MapContext = {
  organizationId: ORG,
  channelId: CHANNEL,
  origin: "history",
  chatName: (jid) => (jid === GROUP ? { texto: "Familia", rango: 2, marca: 1 } : null),
};

function ok(result: MapResult) {
  if (result.status !== "ok") throw new Error(`se esperaba ok y llegó ${result.reason}`);
  // Todo lo que sale del mapper debe cumplir el contrato del núcleo.
  expect(HistoryEventV2.safeParse(result.event).success).toBe(true);
  return result;
}

describe("mapWAMessage: tipos de contenido", () => {
  it("texto entrante con remitente, timestamp y nombre del contacto", () => {
    const r = ok(mapWAMessage(waMessage({ id: "T1", seconds: 1_700_000_000, pushName: "Ana", message: { conversation: "hola" } }), ctx));
    expect(r.event).toMatchObject({
      providerMessageId: "T1",
      chatJid: CONTACT,
      chatKind: "individual",
      direction: "inbound",
      senderJid: CONTACT,
      senderDisplayName: "Ana",
      occurredAt: "2023-11-14T22:13:20.000Z",
      origin: "history",
      content: { type: "text", text: "hola" },
    });
    expect(r.variant).toBe("msg");
    expect(r.needsMedia).toBe(false);
  });

  it("texto extendido citando otro mensaje guarda quotedProviderMessageId", () => {
    const r = ok(
      mapWAMessage(
        waMessage({ id: "T2", message: { extendedTextMessage: { text: "respuesta", contextInfo: { stanzaId: "T1" } } } }),
        ctx,
      ),
    );
    expect(r.event.quotedProviderMessageId).toBe("T1");
    expect(r.event.content).toEqual({ type: "text", text: "respuesta" });
  });

  it("imagen con leyenda: media pendiente de descarga", () => {
    const r = ok(
      mapWAMessage(waMessage({ id: "I1", message: { imageMessage: { mimetype: "image/jpeg", caption: "foto", fileLength: 1234 } } }), ctx),
    );
    expect(r.needsMedia).toBe(true);
    expect(r.event.content).toEqual({
      type: "media",
      media: {
        kind: "image",
        mimeType: "image/jpeg",
        fileName: null,
        fileSize: 1234,
        sha256: null,
        objectKey: null,
        voiceNote: false,
        unavailableReason: null,
        caption: "foto",
      },
    });
  });

  it("nota de voz: audio con ptt marca voiceNote", () => {
    const r = ok(
      mapWAMessage(waMessage({ id: "A1", message: { audioMessage: { mimetype: "audio/ogg; codecs=opus", ptt: true, fileLength: 999 } } }), ctx),
    );
    expect(r.event.content).toMatchObject({ type: "media", media: { kind: "audio", voiceNote: true, fileSize: 999 } });
  });

  it("audio sin ptt no es nota de voz", () => {
    const r = ok(mapWAMessage(waMessage({ id: "A2", message: { audioMessage: { mimetype: "audio/mpeg", ptt: false } } }), ctx));
    expect(r.event.content).toMatchObject({ type: "media", media: { kind: "audio", voiceNote: false } });
  });

  it("video, sticker y documento conservan nombre de archivo cuando lo hay", () => {
    const video = ok(mapWAMessage(waMessage({ id: "V1", message: { videoMessage: { mimetype: "video/mp4", caption: "clip" } } }), ctx));
    expect(video.event.content).toMatchObject({ type: "media", media: { kind: "video", caption: "clip" } });

    const sticker = ok(mapWAMessage(waMessage({ id: "S1", message: { stickerMessage: { mimetype: "image/webp" } } }), ctx));
    expect(sticker.event.content).toMatchObject({ type: "media", media: { kind: "sticker" } });

    const doc = ok(
      mapWAMessage(waMessage({ id: "D1", message: { documentMessage: { mimetype: "application/pdf", fileName: "contrato.pdf", fileLength: 2000 } } }), ctx),
    );
    expect(doc.event.content).toMatchObject({ type: "media", media: { kind: "document", fileName: "contrato.pdf", fileSize: 2000 } });
  });

  it("documento con leyenda (envoltorio) se desenvuelve", () => {
    const r = ok(
      mapWAMessage(
        waMessage({
          id: "D2",
          message: {
            documentWithCaptionMessage: {
              message: { documentMessage: { mimetype: "application/pdf", fileName: "a.pdf", caption: "lee esto" } },
            },
          },
        }),
        ctx,
      ),
    );
    expect(r.event.content).toMatchObject({ type: "media", media: { kind: "document", caption: "lee esto" } });
  });

  it("medio mayor que el límite se encola como cualquier medio: el tamaño se comprueba al descargar (D42)", () => {
    const r = ok(mapWAMessage(waMessage({ id: "BIG", message: { videoMessage: { mimetype: "video/mp4", fileLength: 50 * 1024 * 1024 } } }), ctx));
    expect(r.needsMedia).toBe(true);
    expect(r.event.content).toMatchObject({ type: "media", media: { unavailableReason: null, fileSize: 50 * 1024 * 1024 } });
  });

  it("ubicación en vivo y ubicación normal", () => {
    const loc = ok(
      mapWAMessage(waMessage({ id: "L1", message: { locationMessage: { degreesLatitude: 19.43, degreesLongitude: -99.13, name: "Zócalo" } } }), ctx),
    );
    expect(loc.event.content).toEqual({ type: "location", lat: 19.43, lng: -99.13, label: "Zócalo" });

    const live = ok(
      mapWAMessage(waMessage({ id: "L2", message: { liveLocationMessage: { degreesLatitude: 1, degreesLongitude: 2 } } }), ctx),
    );
    expect(live.event.content).toEqual({ type: "location", lat: 1, lng: 2, label: null });
  });

  it("contacto y lista de contactos", () => {
    const one = ok(mapWAMessage(waMessage({ id: "C1", message: { contactMessage: { displayName: "Luis", vcard: "BEGIN:VCARD" } } }), ctx));
    expect(one.event.content).toEqual({ type: "contact", displayName: "Luis", vcard: "BEGIN:VCARD" });

    const many = ok(
      mapWAMessage(
        waMessage({
          id: "C2",
          message: { contactsArrayMessage: { displayName: "Dos", contacts: [{ vcard: "V1" }, { vcard: "V2" }] } },
        }),
        ctx,
      ),
    );
    expect(many.event.content).toEqual({ type: "contact", displayName: "Dos", vcard: "V1\nV2" });
  });

  it("encuesta: pregunta y opciones (la versión del esquema puede cambiar)", () => {
    const r = ok(
      mapWAMessage(
        waMessage({
          id: "P1",
          message: { pollCreationMessageV3: { name: "¿Almuerzo?", options: [{ optionName: "Sí" }, { optionName: "No" }] } },
        }),
        ctx,
      ),
    );
    expect(r.event.content).toEqual({ type: "poll", question: "¿Almuerzo?", options: ["Sí", "No"] });
  });

  it("tipo no soportado se guarda como unsupported con el tipo original", () => {
    const r = ok(mapWAMessage(waMessage({ id: "U1", message: { albumMessage: { expectedImageCount: 2 } } }), ctx));
    expect(r.event.content).toEqual({ type: "unsupported", rawType: "albumMessage" });
  });

  it("aviso de sistema (stub) sin contenido se guarda como system", () => {
    const r = ok(
      mapWAMessage(waMessage({ id: "SYS1", jid: GROUP, stubType: WAMessageStubType.GROUP_PARTICIPANT_ADD, stubParams: ["Ana"] }), ctx),
    );
    expect(r.event.content.type).toBe("system");
    expect(r.event.chatKind).toBe("group");
    expect(r.event.chatDisplayName).toBe("Familia");
  });

  it("aviso de sistema cuyo tipo llega como nombre del enum (captura real) no falla y deja el texto del aviso", () => {
    // La captura de la primera conexión trae el tipo como texto ("GROUP_CREATE"), no como número.
    const nombre = "GROUP_PARTICIPANT_ADD" as unknown as number;
    const r = ok(mapWAMessage(waMessage({ id: "SYS2", jid: GROUP, stubType: nombre, stubParams: ["Ana"] }), ctx));
    expect(r.event.content).toMatchObject({ type: "system", text: "Aviso de sistema (group_participant_add): Ana" });
  });

  it("aviso de sistema con tipo numérico sin nombre conocido usa tipo_<n>", () => {
    const r = ok(mapWAMessage(waMessage({ id: "SYS3", jid: GROUP, stubType: 999_999 }), ctx));
    expect(r.event.content).toMatchObject({ type: "system", text: "Aviso de sistema (tipo_999999)" });
  });
});

describe("mapWAMessage: direcciones, grupos y omisiones", () => {
  it("mensaje saliente (fromMe) es outbound y no tiene remitente", () => {
    const r = ok(mapWAMessage(waMessage({ id: "O1", fromMe: true, pushName: "yo", message: { conversation: "enviado desde el teléfono" } }), ctx));
    expect(r.event).toMatchObject({ direction: "outbound", senderJid: null, senderDisplayName: null, content: { type: "text" } });
  });

  it("grupo entrante usa el participante como remitente y su pushName", () => {
    const participant = "5215599999999@s.whatsapp.net";
    const r = ok(
      mapWAMessage(waMessage({ id: "G1", jid: GROUP, participant, pushName: "Pedro", message: { conversation: "buenos días" } }), ctx),
    );
    expect(r.event).toMatchObject({
      chatJid: GROUP,
      chatKind: "group",
      chatDisplayName: "Familia",
      direction: "inbound",
      senderJid: participant,
      senderDisplayName: "Pedro",
    });
  });

  it("edición: evento sobre el mensaje original con editedAt y variante propia", () => {
    const r = ok(
      mapWAMessage(
        waMessage({
          id: "E1",
          seconds: 1_700_000_100,
          fromMe: true,
          message: {
            protocolMessage: {
              type: 14,
              key: { remoteJid: CONTACT, fromMe: true, id: "T1" },
              editedMessage: { conversation: "hola corregido" },
            },
          },
        }),
        ctx,
      ),
    );
    expect(r.variant).toBe("edit:1700000100");
    expect(r.event).toMatchObject({
      providerMessageId: "T1",
      direction: "outbound",
      editedAt: "2023-11-14T22:15:00.000Z",
      deletedAt: null,
      content: { type: "text", text: "hola corregido" },
    });
  });

  it("revocación: deletedAt sobre el mensaje original con aviso de sistema", () => {
    const r = ok(
      mapWAMessage(
        waMessage({
          id: "R1",
          seconds: 1_700_000_200,
          message: { protocolMessage: { type: 0, key: { remoteJid: CONTACT, fromMe: false, id: "T1" } } },
        }),
        ctx,
      ),
    );
    expect(r.variant).toBe("revoke");
    expect(r.event).toMatchObject({
      providerMessageId: "T1",
      direction: "inbound",
      deletedAt: "2023-11-14T22:16:40.000Z",
      content: { type: "system", text: "Mensaje eliminado" },
    });
  });

  it("revocación enviada en otro chat: el evento se ubica en el chat del mensaje objetivo", () => {
    // Regresión (simulador E2E): ubicar la revocación en el chat de su clave exterior duplicaba el
    // mensaje objetivo en otro chat y chocaba con la unicidad (canal, providerMessageId).
    const TARGET_CHAT = "34600000001@s.whatsapp.net";
    const r = ok(
      mapWAMessage(
        waMessage({
          id: "R2",
          seconds: 1_700_000_300,
          message: { protocolMessage: { type: 0, key: { remoteJid: TARGET_CHAT, fromMe: false, id: "T2" } } },
          jid: CONTACT,
        }),
        ctx,
      ),
    );
    expect(r.event).toMatchObject({ chatJid: TARGET_CHAT, chatKind: "individual", providerMessageId: "T2" });
  });

  it("reacciones, votos y protocolos de sincronización se omiten", () => {
    const reaction = mapWAMessage(waMessage({ id: "X1", message: { reactionMessage: { key: { id: "T1" }, text: "👍" } } }), ctx);
    expect(reaction).toEqual({ status: "skipped", reason: "reaccion" });

    const sync = mapWAMessage(
      waMessage({ id: "X2", message: { protocolMessage: { type: 5, historySyncNotification: {} } } }),
      ctx,
    );
    expect(sync).toEqual({ status: "skipped", reason: "protocolo" });

    const vote = mapWAMessage(waMessage({ id: "X3", message: { pollUpdateMessage: {} } }), ctx);
    expect(vote).toEqual({ status: "skipped", reason: "voto" });
  });

  it("estados y mensajes sin clave se omiten", () => {
    expect(mapWAMessage(waMessage({ id: "Z1", jid: "status@broadcast", message: { conversation: "estado" } }), ctx)).toEqual({
      status: "skipped",
      reason: "estado",
    });
    const noId = waMessage({ id: "", message: { conversation: "x" } });
    expect(mapWAMessage(noId, ctx)).toEqual({ status: "skipped", reason: "sin_identificador" });
  });
});

describe("mapWAMessage: alias del chat (@lid con número)", () => {
  it("un chat @lid con remoteJidAlt lleva el número como chatAlternateJid", () => {
    const lid = "280293961420929@lid";
    const pn = "573126314409@s.whatsapp.net";
    const r = ok(
      mapWAMessage(waMessage({ id: "LA1", jid: lid, remoteJidAlt: pn, pushName: "Ana", message: { conversation: "hola" } }), ctx),
    );
    expect(r.event.chatJid).toBe(lid);
    expect(r.event.chatAlternateJid).toBe(pn);
  });

  it("sin remoteJidAlt el evento sale sin alias", () => {
    const r = ok(mapWAMessage(waMessage({ id: "LA2", jid: CONTACT, message: { conversation: "hola" } }), ctx));
    expect(r.event.chatAlternateJid ?? null).toBeNull();
  });
});
