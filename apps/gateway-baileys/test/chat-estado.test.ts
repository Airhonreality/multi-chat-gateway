import { describe, expect, it } from "vitest";
import { HistoryChatState } from "@agency/contracts";
import { comoContratoEstado, EstadosDeChatPendientes, estadoDeChat, marcaEnMs, numeroDeBaileys } from "../src/history/chat-estado";

/*
 * H5 (gateway): lectura del estado de chats de WhatsApp (fijado, archivado, última actividad) y su contrato hacia el núcleo.
 */

const ORG = "11111111-1111-4111-8111-111111111111";
const CANAL = "22222222-2222-4222-8222-222222222222";
const JID = "5215512345678@s.whatsapp.net";
const MS_2025 = 1_750_000_000_000;
const SEG_2023 = 1_700_000_000;

describe("marcas de chat (unidades)", () => {
  it("una marca en segundos se pasa a milisegundos y una en milisegundos se deja igual", () => {
    expect(marcaEnMs(SEG_2023)).toBe(SEG_2023 * 1000);
    expect(marcaEnMs(MS_2025)).toBe(MS_2025);
  });

  it("cero, nulo, no numérico o fuera del rango de fechas no son marca", () => {
    expect(marcaEnMs(0)).toBeUndefined();
    expect(marcaEnMs(null)).toBeUndefined();
    expect(marcaEnMs("1700000000")).toBeUndefined();
    expect(marcaEnMs(10)).toBeUndefined(); // 10 s es 1970: fuera del rango de fechas válidas
    expect(marcaEnMs(5_000_000_000_000)).toBeUndefined(); // fuera de 2100
  });

  it("un Long (con toNumber) se lee como número", () => {
    expect(numeroDeBaileys({ toNumber: () => SEG_2023 })).toBe(SEG_2023);
    expect(numeroDeBaileys(undefined)).toBeNull();
  });
});

describe("estado de un chat", () => {
  it("en una lista completa de historial, un chat sin fijar ni archivar queda desfijado y no archivado", () => {
    expect(estadoDeChat({ id: JID }, true)).toEqual({ chatJid: JID, pinnedAt: null, archived: false });
  });

  it("en chats.upsert/update, un campo ausente no cambia nada: sin datos, no hay estado", () => {
    expect(estadoDeChat({ id: JID }, false)).toBeNull();
    expect(estadoDeChat({ id: JID, pinned: undefined, archived: undefined }, false)).toBeNull();
  });

  it("pinned null desfija; una marca fija el chat en ms; archived es booleano; la actividad se pasa a ms", () => {
    expect(estadoDeChat({ id: JID, pinned: null }, false)).toEqual({ chatJid: JID, pinnedAt: null });
    expect(estadoDeChat({ id: JID, pinned: MS_2025, archived: true }, false)).toEqual({
      chatJid: JID,
      pinnedAt: MS_2025,
      archived: true,
    });
    expect(estadoDeChat({ id: JID, conversationTimestamp: SEG_2023 }, false)).toEqual({
      chatJid: JID,
      waConversationAt: SEG_2023 * 1000,
    });
  });

  it("una marca de fijado inválida no cambia el estado (no se confunde con desfijado)", () => {
    expect(estadoDeChat({ id: JID, pinned: "x" }, false)).toBeNull();
  });

  it("sin id, el chat se ignora", () => {
    expect(estadoDeChat({ id: null, archived: true }, true)).toBeNull();
  });
});

describe("contrato y cola de estados", () => {
  it("comoContratoEstado produce un HistoryChatState válido, con horas ISO, y omite lo que no cambió", () => {
    const contrato = comoContratoEstado({ chatJid: JID, pinnedAt: MS_2025, waConversationAt: SEG_2023 * 1000 }, { organizationId: ORG, channelId: CANAL });
    expect(contrato).toEqual({
      schemaVersion: 1,
      organizationId: ORG,
      channelId: CANAL,
      provider: "baileys-gateway",
      chatJid: JID,
      pinnedAt: new Date(MS_2025).toISOString(),
      waConversationAt: new Date(SEG_2023 * 1000).toISOString(),
    });
    expect("archived" in contrato).toBe(false);
    expect(HistoryChatState.safeParse(contrato).success).toBe(true);
  });

  it("la cola fusiona por campo (lo último gana), saca lotes y restore no pisa lo que llegó después", () => {
    const cola = new EstadosDeChatPendientes();
    cola.add([{ chatJid: JID, archived: false }]);
    cola.add([{ chatJid: JID, archived: true }, { chatJid: "otro@s.whatsapp.net", pinnedAt: null }]);
    expect(cola.size).toBe(2);
    const lote = cola.take(1);
    expect(lote).toEqual([{ chatJid: JID, archived: true }]);
    // Llega otro estado del mismo chat mientras el lote se envía: gana el nuevo al devolver el lote fallido.
    cola.add([{ chatJid: JID, pinnedAt: MS_2025 }]);
    cola.restore(lote);
    const resto = cola.take(10);
    expect(resto).toContainEqual({ chatJid: JID, archived: true, pinnedAt: MS_2025 });
    expect(resto).toContainEqual({ chatJid: "otro@s.whatsapp.net", pinnedAt: null });
    expect(cola.size).toBe(0);
  });
});
