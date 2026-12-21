import { describe, expect, it } from "vitest";
import { replayLineas } from "./c1-replay";
import { tablasQueDifieren } from "./clave-natural";
import { CHATS, capturaCompleta, generarMensajes, simularApagon } from "./apagon-sintetico";

/** Ventana central: 20 de los 60 mensajes, índices [20, 40). */
const VENTANA: [number, number] = [20, 40];

describe("arnés de apagón sintético con la recuperación real (D118)", () => {
  it("la base con apagón es igual a la completa por clave natural, con cobertura 20 de 20 y R1 y R2 en 0", async () => {
    const mensajes = generarMensajes();
    const completa = await replayLineas(capturaCompleta(mensajes), { medirInvariantes: true });
    const informe = await simularApagon({ mensajes, ventana: VENTANA });
    const conApagon = await replayLineas(informe.lineas, { medirInvariantes: true });

    // Que el escenario ejercita algo: 60 mensajes en la base, 40 en vivo y una página por chat recuperado.
    expect(completa.tablas.find((t) => t.tabla === "messages")?.filas).toBe(60);
    expect(informe.lineas.filter((l) => l.includes('"messages.upsert"')).length).toBe(40);
    expect(informe.peticiones).toBe(CHATS.length);

    // Cobertura y R5: la ventana entera vuelve y no hay huecos.
    expect(informe.cobertura).toEqual({ mensajesVentana: 20, recuperados: 20 });
    expect(informe.huecos).toEqual([]);
    expect(informe.huecosSinMotivo).toBe(0);
    expect(informe.resultadosPorChat).toEqual(Object.fromEntries(CHATS.map((jid) => [jid, "ok"])));

    // Hash por clave natural igual entre las dos pasadas.
    expect(tablasQueDifieren(completa.tablas, conApagon.tablas)).toEqual([]);
    expect(conApagon.sha256).toBe(completa.sha256);

    // R1 y R2 a 0 en ambas pasadas.
    for (const invariantes of [completa.invariantes, conApagon.invariantes]) {
      expect(invariantes).toBeDefined();
      expect(invariantes?.duplicadosProviderMessageId).toBe(0);
      expect(invariantes?.chatsSinUltimoMensajeNulo).toBe(0);
      expect(invariantes?.chatsUltimoMensajeDistinto).toBe(0);
      expect(invariantes?.inversiones).toBe(0);
      expect(invariantes?.mensajesFueraDePosicion).toBe(0);
      expect(invariantes?.chatsSecuenciaRota).toBe(0);
    }
  }, 120_000);

  it("caso negativo: si la recuperación omite un mensaje de la ventana, el hash difiere y el hueco sale en R5 sin motivo", async () => {
    const mensajes = generarMensajes();
    const completa = await replayLineas(capturaCompleta(mensajes));
    const omitido = mensajes[25]!;
    const informe = await simularApagon({ mensajes, ventana: VENTANA, fallo: { tipo: "omitir", id: omitido.id } });
    const conApagon = await replayLineas(informe.lineas);

    expect(informe.cobertura).toEqual({ mensajesVentana: 20, recuperados: 19 });
    expect(informe.huecos).toEqual([{ chatJid: omitido.jid, providerMessageId: omitido.id, motivo: null }]);
    // El gateway no ve la omisión: el chat queda "ok" y el hueco no tiene motivo. R5 lo marca.
    expect(informe.huecosSinMotivo).toBe(1);

    expect(tablasQueDifieren(completa.tablas, conApagon.tablas)).toContain("messages");
    expect(conApagon.sha256).not.toBe(completa.sha256);
    expect(conApagon.tablas.find((t) => t.tabla === "messages")?.filas).toBe(59);
  }, 120_000);

  it("caso negativo: si una página no llega (timeout), los huecos de ese chat salen en R5 con su motivo de la lista cerrada", async () => {
    const mensajes = generarMensajes();
    const completa = await replayLineas(capturaCompleta(mensajes));
    const jid = CHATS[0];
    const informe = await simularApagon({ mensajes, ventana: VENTANA, fallo: { tipo: "timeout", jid } });
    const conApagon = await replayLineas(informe.lineas);

    const delChat = mensajes.slice(VENTANA[0], VENTANA[1]).filter((m) => m.jid === jid);
    expect(informe.resultadosPorChat[jid]).toBe("sin_bloque_on_demand");
    expect(informe.cobertura).toEqual({ mensajesVentana: 20, recuperados: 20 - delChat.length });
    expect(informe.huecos.map((h) => h.providerMessageId)).toEqual(delChat.map((m) => m.id));
    // Todos los huecos llevan motivo: R5 se cumple, aunque la base quede incompleta.
    expect(informe.huecos.every((h) => h.motivo === "sin_bloque_on_demand")).toBe(true);
    expect(informe.huecosSinMotivo).toBe(0);

    expect(tablasQueDifieren(completa.tablas, conApagon.tablas)).toContain("messages");
    expect(conApagon.sha256).not.toBe(completa.sha256);
  }, 120_000);
});
