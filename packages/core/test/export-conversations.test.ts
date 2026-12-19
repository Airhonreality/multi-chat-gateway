import { describe, expect, it } from "vitest";
import { exportConversations, type ExportDeps } from "../src";
import type { Conversation, Message, Contact } from "../src";
import { FixedClock, newConversation, ORG, OTHER_ORG } from "./fakes";

const CONV_A = "a0000000-0000-4000-8000-00000000000a";
const CONV_B = "a0000000-0000-4000-8000-00000000000b";
const CONV_OTRA_ORG = "a0000000-0000-4000-8000-0000000000ff";
const CONTACT_A = "c0000000-0000-4000-8000-00000000000a";
const CONTACT_B = "c0000000-0000-4000-8000-00000000000b";

/** 2026-12-15 14:30 UTC: en Bogotá (UTC-5) son las 09:30 del mismo día. */
const INSTANT = new Date("2026-12-15T14:30:00.000Z");

let seq = 0;
function msg(over: Partial<Message> & { conversationId: string }): Message {
  seq += 1;
  return {
    id: `m-${seq}`,
    organizationId: ORG,
    seq,
    direction: "inbound",
    authorType: "contact",
    authorMembershipId: null,
    aiRunId: null,
    contentType: "text",
    body: "hola",
    content: { type: "text", text: "hola" },
    status: "received",
    providerMessageId: `wa-${seq}`,
    clientRef: `ref-${seq}`,
    error: null,
    sentAt: null,
    deliveredAt: null,
    readAt: null,
    createdAt: INSTANT,
    ...over,
  };
}

function contact(id: string, displayName: string): Contact {
  return {
    id,
    organizationId: ORG,
    displayName,
    phoneE164: null,
    email: null,
    tags: [],
    stageId: null,
    projectId: null,
    segment: "other",
    notesPinned: null,
    createdAt: INSTANT,
    updatedAt: INSTANT,
  };
}

interface Fixture {
  conversations: Conversation[];
  messages: Message[];
  contacts: Contact[];
}

function depsDe(fx: Fixture, now: Date = INSTANT): ExportDeps {
  return {
    clock: new FixedClock(now),
    conversations: {
      async listByOrganization(org) {
        return fx.conversations.filter((c) => c.organizationId === org);
      },
      async findById(id, org) {
        return fx.conversations.find((c) => c.id === id && c.organizationId === org) ?? null;
      },
    },
    messages: {
      async findByConversation(conversationId, org) {
        return fx.messages.filter((m) => m.conversationId === conversationId && m.organizationId === org);
      },
    },
    contacts: {
      async findById(id, org) {
        return fx.contacts.find((c) => c.id === id && c.organizationId === org) ?? null;
      },
    },
  };
}

function fixtureBase(): Fixture {
  const conversations = [
    newConversation({ id: CONV_A, contactId: CONTACT_A }),
    newConversation({ id: CONV_B, contactId: CONTACT_B }),
  ];
  const messages = [
    msg({ conversationId: CONV_A, body: "buenas, ¿tienen disponible?", content: { type: "text", text: "buenas, ¿tienen disponible?" }, createdAt: new Date("2026-12-15T14:00:00Z") }),
    msg({ conversationId: CONV_A, direction: "outbound", authorType: "human", body: "sí, claro", content: { type: "text", text: "sí, claro" }, createdAt: new Date("2026-12-15T14:05:00Z") }),
    msg({ conversationId: CONV_B, body: "¿cuánto cuesta?", content: { type: "text", text: "¿cuánto cuesta?" }, createdAt: new Date("2026-12-15T15:00:00Z") }),
  ];
  return {
    conversations,
    messages,
    contacts: [contact(CONTACT_A, "Ana"), contact(CONTACT_B, "Beto")],
  };
}

function parseJson(content: string): { mensajes: Array<Record<string, unknown>>; conversaciones: number; zonaHoraria: string } {
  return JSON.parse(content);
}

describe("exportConversations: alcance", () => {
  it("'all' exporta todas las conversaciones de la organización con mensajes, en orden cronológico", async () => {
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "json", timeZone: "UTC" }, depsDe(fixtureBase()));
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.value.conversationCount).toBe(2);
    expect(out.value.messageCount).toBe(3);
    const doc = parseJson(out.value.content);
    expect(doc.mensajes.map((m) => m.texto)).toEqual(["buenas, ¿tienen disponible?", "sí, claro", "¿cuánto cuesta?"]);
    expect(out.value.missingIds).toEqual([]);
  });

  it("con selección exporta solo los ids elegidos y no repite duplicados", async () => {
    const out = await exportConversations(
      { organizationId: ORG, conversationIds: [CONV_B, CONV_B], format: "json", timeZone: "UTC" },
      depsDe(fixtureBase()),
    );
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.conversationCount).toBe(1);
    expect(out.value.messageCount).toBe(1);
    const doc = parseJson(out.value.content);
    expect(doc.mensajes.every((m) => m.conversacionId === CONV_B)).toBe(true);
  });

  it("un id que no existe en la organización se reporta como faltante y no se exporta", async () => {
    const fx = fixtureBase();
    fx.conversations.push(newConversation({ id: CONV_OTRA_ORG, organizationId: OTHER_ORG, contactId: null }));
    fx.messages.push(msg({ conversationId: CONV_OTRA_ORG, organizationId: OTHER_ORG, body: "secreto" }));
    const out = await exportConversations(
      { organizationId: ORG, conversationIds: [CONV_A, CONV_OTRA_ORG], format: "json", timeZone: "UTC" },
      depsDe(fx),
    );
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.missingIds).toEqual([CONV_OTRA_ORG]);
    expect(out.value.content).not.toContain("secreto");
    expect(out.value.conversationCount).toBe(1);
  });

  it("'all' no incluye conversaciones de otra organización", async () => {
    const fx = fixtureBase();
    fx.conversations.push(newConversation({ id: CONV_OTRA_ORG, organizationId: OTHER_ORG, contactId: null }));
    fx.messages.push(msg({ conversationId: CONV_OTRA_ORG, organizationId: OTHER_ORG, body: "ajeno" }));
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "txt", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.content).not.toContain("ajeno");
  });

  it("omite conversaciones sin mensajes y mensajes eliminados para todos", async () => {
    const fx = fixtureBase();
    fx.conversations.push(newConversation({ id: "a0000000-0000-4000-8000-0000000000cc", contactId: null }));
    fx.messages.push(msg({ conversationId: CONV_B, body: "borrado", deletedAt: INSTANT }));
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "json", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.conversationCount).toBe(2);
    expect(out.value.content).not.toContain("borrado");
  });
});

describe("exportConversations: formatos", () => {
  it("JSON trae los campos pedidos por mensaje y el nombre del archivo", async () => {
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: "UTC" }, depsDe(fixtureBase()));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.mimeType).toBe("application/json; charset=utf-8");
    expect(out.value.filename).toBe("exportacion-conversaciones-2026-12-15.json");
    const doc = parseJson(out.value.content);
    expect(doc.conversaciones).toBe(1);
    expect(doc.mensajes[0]).toEqual({
      conversacionId: CONV_A,
      contacto: "Ana",
      fecha: "2026-12-15",
      hora: "14:00:00",
      instante: "2026-12-15T14:00:00.000Z",
      enviadoPor: "contacto",
      tipo: "texto",
      texto: "buenas, ¿tienen disponible?",
    });
    expect(doc.mensajes[1].enviadoPor).toBe("operador");
  });

  it("TXT es legible: una línea por mensaje agrupada por conversación", async () => {
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "txt", timeZone: "UTC" }, depsDe(fixtureBase()));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.mimeType).toBe("text/plain; charset=utf-8");
    expect(out.value.filename).toBe("exportacion-conversaciones-2026-12-15.txt");
    const lines = out.value.content.split("\n");
    expect(lines).toContain(`=== Conversación: Ana (${CONV_A}) ===`);
    expect(lines).toContain("[2026-12-15 14:00] Contacto · texto: buenas, ¿tienen disponible?");
    expect(lines).toContain("[2026-12-15 14:05] Operador · texto: sí, claro");
    expect(lines).toContain("[2026-12-15 15:00] Contacto · texto: ¿cuánto cuesta?");
  });

  it("TXT indenta las líneas siguientes de un mensaje con saltos de línea", async () => {
    const fx = fixtureBase();
    fx.messages = [msg({ conversationId: CONV_A, body: "línea uno\nlínea dos", content: { type: "text", text: "línea uno\nlínea dos" }, createdAt: new Date("2026-12-15T14:00:00Z") })];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "txt", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.content).toContain("[2026-12-15 14:00] Contacto · texto: línea uno\n  línea dos");
  });

  it("formato desconocido o lista vacía se rechazan", async () => {
    const deps = depsDe(fixtureBase());
    const badFormat = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "csv" as "json", timeZone: "UTC" }, deps);
    expect(badFormat).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
    const vacia = await exportConversations({ organizationId: ORG, conversationIds: [], format: "json", timeZone: "UTC" }, deps);
    expect(vacia).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });
});

describe("exportConversations: zona horaria del operador", () => {
  const cases: Array<[string, string, string]> = [
    ["America/Bogota", "2026-12-15", "09:30:00"],
    ["Asia/Tokyo", "2026-12-15", "23:30:00"],
    ["Pacific/Kiritimati", "2026-12-16", "04:30:00"],
  ];
  for (const [zone, fecha, hora] of cases) {
    it(`${zone}: fecha y hora locales, instante UTC intacto`, async () => {
      const fx = fixtureBase();
      fx.messages = [msg({ conversationId: CONV_A, createdAt: INSTANT })];
      const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: zone }, depsDe(fx));
      if (!out.ok) throw new Error(out.error.message);
      const doc = JSON.parse(out.value.content) as { zonaHoraria: string; mensajes: Array<Record<string, string>> };
      expect(doc.zonaHoraria).toBe(zone);
      expect(doc.mensajes[0].fecha).toBe(fecha);
      expect(doc.mensajes[0].hora).toBe(hora);
      expect(doc.mensajes[0].instante).toBe("2026-12-15T14:30:00.000Z");
    });
  }

  it("el TXT usa la misma zona", async () => {
    const fx = fixtureBase();
    fx.messages = [msg({ conversationId: CONV_A, body: "hola", createdAt: INSTANT })];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "txt", timeZone: "America/Bogota" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.content).toContain("[2026-12-15 09:30] Contacto · texto: hola");
    expect(out.value.content).toContain("Zona horaria: America/Bogota");
  });

  it("una zona que no existe se rechaza", async () => {
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "json", timeZone: "Marte/Olympus" }, depsDe(fixtureBase()));
    expect(out).toMatchObject({ ok: false, error: { code: "INVALID_INPUT" } });
  });

  it("sin zona indicada usa la del servidor (no vacía)", async () => {
    const out = await exportConversations({ organizationId: ORG, conversationIds: "all", format: "json" }, depsDe(fixtureBase()));
    if (!out.ok) throw new Error(out.error.message);
    expect(parseJson(out.value.content).zonaHoraria.length).toBeGreaterThan(0);
  });
});

describe("exportConversations: tipos y notas de voz", () => {
  it("nota de voz sin transcripción: tipo nota_de_voz y transcripcion '[transcripción pendiente]', sin texto inventado", async () => {
    const fx = fixtureBase();
    fx.messages = [
      msg({
        conversationId: CONV_A,
        contentType: "audio",
        body: null,
        content: { type: "media", media: { kind: "audio", mimeType: "audio/ogg", fileName: null, fileSize: 1200, sha256: null, objectKey: null, voiceNote: true, unavailableReason: null, caption: null } },
      }),
    ];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    const [m] = parseJson(out.value.content).mensajes as Array<Record<string, string>>;
    expect(m.tipo).toBe("nota_de_voz");
    expect(m.transcripcion).toBe("[transcripción pendiente]");
    expect(m.texto).toBe("");
  });

  it("nota de voz sin transcripción se ve en el TXT como '[transcripción pendiente]'", async () => {
    const fx = fixtureBase();
    fx.messages = [
      msg({
        conversationId: CONV_A,
        direction: "outbound",
        authorType: "device",
        contentType: "audio",
        body: null,
        content: { type: "media", media: { kind: "audio", mimeType: "audio/ogg", fileName: null, fileSize: null, sha256: null, objectKey: null, voiceNote: true, unavailableReason: null, caption: null } },
        createdAt: new Date("2026-12-15T14:00:00Z"),
      }),
    ];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "txt", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.content).toContain("[2026-12-15 14:00] Operador · nota de voz: [transcripción pendiente]");
  });

  it("imagen con leyenda, documento, audio que no es nota de voz y mensaje de IA", async () => {
    const fx = fixtureBase();
    fx.messages = [
      msg({ conversationId: CONV_A, contentType: "image", body: "catálogo", content: { type: "media", media: { kind: "image", mimeType: "image/jpeg", fileName: null, fileSize: null, sha256: null, objectKey: null, voiceNote: false, unavailableReason: null, caption: "catálogo" } }, createdAt: new Date("2026-12-15T14:01:00Z") }),
      msg({ conversationId: CONV_A, contentType: "document", body: null, content: { type: "media", media: { kind: "document", mimeType: "application/pdf", fileName: "precios.pdf", fileSize: 10, sha256: null, objectKey: null, voiceNote: false, unavailableReason: null, caption: null } }, createdAt: new Date("2026-12-15T14:02:00Z") }),
      msg({ conversationId: CONV_A, contentType: "audio", body: null, content: { type: "media", media: { kind: "audio", mimeType: "audio/mpeg", fileName: null, fileSize: null, sha256: null, objectKey: null, voiceNote: false, unavailableReason: null, caption: null } }, createdAt: new Date("2026-12-15T14:03:00Z") }),
      msg({ conversationId: CONV_A, direction: "outbound", authorType: "ai", body: "claro, te ayudo", content: { type: "text", text: "claro, te ayudo" }, createdAt: new Date("2026-12-15T14:04:00Z") }),
    ];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    const mensajes = parseJson(out.value.content).mensajes as Array<Record<string, unknown>>;
    expect(mensajes.map((m) => m.tipo)).toEqual(["imagen", "documento", "audio", "texto"]);
    expect(mensajes[0].texto).toBe("catálogo");
    expect(mensajes[0]).not.toHaveProperty("transcripcion");
    expect(mensajes[3].enviadoPor).toBe("ia");
  });

  const voz = (transcription?: unknown, extra: Record<string, unknown> = {}) =>
    msg({
      conversationId: CONV_A,
      contentType: "audio",
      body: null,
      content: {
        type: "media",
        media: { kind: "audio", voiceNote: true, mimeType: "audio/ogg", fileName: null, fileSize: 900, sha256: null, objectKey: "media/x/y", unavailableReason: null, caption: null, ...extra, ...(transcription ? { transcription } : {}) },
      },
    });

  async function transcripcionDe(messages: Message[]): Promise<string> {
    const fx = fixtureBase();
    fx.messages = messages;
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    const [m] = parseJson(out.value.content).mensajes as Array<Record<string, string>>;
    return m.transcripcion;
  }

  it("transcrita: exporta el texto", async () => {
    const t = await transcripcionDe([voz({ status: "transcrita", text: "quiero dos cajas", model: "whisperx:small", attempts: 1, lastError: null, nextAttemptAt: null, transcribedAt: "2026-12-15T14:31:00.000Z" })]);
    expect(t).toBe("quiero dos cajas");
  });

  it("pendiente con reintento programado: sigue marcada como pendiente", async () => {
    const t = await transcripcionDe([voz({ status: "pendiente", text: null, model: "whisperx:small", attempts: 1, lastError: "tiempo agotado", nextAttemptAt: "2026-12-15T14:32:00.000Z", transcribedAt: null })]);
    expect(t).toBe("[transcripción pendiente]");
  });

  it("fallida tras agotar reintentos: se dice fallida, nunca se inventa texto", async () => {
    const t = await transcripcionDe([voz({ status: "fallida", text: null, model: "whisperx:small", attempts: 4, lastError: "motor de transcripción falló", nextAttemptAt: null, transcribedAt: null })]);
    expect(t).toBe("[transcripción fallida]");
  });

  it("transcrita con texto vacío (silencio): se indica sin inventar", async () => {
    const t = await transcripcionDe([voz({ status: "transcrita", text: "  ", model: "whisperx:small", attempts: 1, lastError: null, nextAttemptAt: null, transcribedAt: "2026-12-15T14:31:00.000Z" })]);
    expect(t).toBe("[sin voz reconocible]");
  });

  it("audio no descargado (unavailableReason): se indica como no disponible", async () => {
    const t = await transcripcionDe([voz(undefined, { objectKey: null, unavailableReason: "demasiado_grande" })]);
    expect(t).toBe("[audio no disponible]");
  });

  it("estado guardado con forma no válida: se trata como pendiente, no se lanza error", async () => {
    const t = await transcripcionDe([voz({ status: "rara" })]);
    expect(t).toBe("[transcripción pendiente]");
  });
});

describe("exportConversations: mensajes omitidos", () => {
  it("omite avisos de sistema y textos vacíos, pero conserva medios sin leyenda", async () => {
    const fx = fixtureBase();
    fx.messages = [
      msg({ conversationId: CONV_A, body: "hola", createdAt: new Date("2026-12-15T14:00:00Z") }),
      msg({ conversationId: CONV_A, contentType: "system", authorType: "system", direction: "outbound", body: null, content: { type: "system", text: "Aviso de sistema (ciphertext)" }, createdAt: new Date("2026-12-15T14:01:00Z") }),
      msg({ conversationId: CONV_A, body: "", content: { type: "text", text: "" }, createdAt: new Date("2026-12-15T14:02:00Z") }),
      msg({ conversationId: CONV_A, contentType: "image", body: null, content: { type: "media", media: { kind: "image", mimeType: "image/jpeg", fileName: null, fileSize: null, sha256: null, objectKey: null, voiceNote: false, unavailableReason: null, caption: null } }, createdAt: new Date("2026-12-15T14:03:00Z") }),
    ];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "json", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.messageCount).toBe(2);
    expect(out.value.omitted).toEqual({ emptyText: 1, systemNotices: 1 });
    const doc = parseJson(out.value.content) as unknown as { mensajesOmitidos: { emptyText: number; systemNotices: number }; mensajes: Array<Record<string, string>> };
    expect(doc.mensajesOmitidos).toEqual({ emptyText: 1, systemNotices: 1 });
    expect(doc.mensajes.map((m) => m.tipo)).toEqual(["texto", "imagen"]);
  });

  it("una conversación que solo tiene avisos no cuenta como exportada", async () => {
    const fx = fixtureBase();
    fx.messages = [msg({ conversationId: CONV_A, contentType: "system", authorType: "system", direction: "outbound", body: null, content: { type: "system", text: "aviso" } })];
    const out = await exportConversations({ organizationId: ORG, conversationIds: [CONV_A], format: "txt", timeZone: "UTC" }, depsDe(fx));
    if (!out.ok) throw new Error(out.error.message);
    expect(out.value.conversationCount).toBe(0);
    expect(out.value.content).toContain("Omitidos: 0 sin texto · 1 avisos de sistema");
  });
});
