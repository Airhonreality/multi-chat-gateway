import { describe, expect, it } from "vitest";
import { CONTACT, GROUP, makeHarness, syncBatch, waMessage } from "./helpers";

/**
 * Unidad 2e (D72, DP2 y DP3, historial): el pushName de un mensaje de historial es una observación de nombre de rango 1
 * (push_name), con la marca de la hora del mensaje y no la de recepción. Reglas de exclusión: (1) un mensaje propio
 * (fromMe) no genera observación; (2) solo un nombre real (esNombreReal) la genera; (3) en un grupo el sujeto es
 * key.participant: sin participant no hay observación y nunca se asigna al JID del grupo.
 *
 * Cada caso lleva un control positivo (otro contacto con un pushName válido en el mismo lote) para que la prueba falle
 * por la regla que falta y no por un fixture.
 */

/** Reloj de recepción de makeHarness (ms). Distinto de la hora de los mensajes, para no confundir las marcas. */
const RELOJ = 1_750_000_000_000;
/** Horas de los mensajes en segundos, como las entrega WhatsApp (sintéticas). */
const SEG_A = 1_750_000_060;
const SEG_B = 1_750_000_120;
/** Contactos sintéticos: nunca un número real. */
const OTRO = "5215500000001@s.whatsapp.net";
const PARTICIPANTE = "5215500000002@s.whatsapp.net";
const PARTICIPANTE_2 = "5215500000003@s.whatsapp.net";

describe("historial: el pushName de un mensaje entrante es una observación de nombre (D72, unidad 2e)", () => {
  it("(a) un mensaje entrante individual con pushName válido, sin otro nombre, guarda ese nombre con rango 1 y la hora del mensaje", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({ messages: [waMessage({ id: "N1", seconds: SEG_A, pushName: "Ana Prueba", message: { conversation: "hola" } })] }),
    );

    expect(h.store.getName(CONTACT)).toEqual({ name: "Ana Prueba", source: "push_name", rango: 1, marca: SEG_A * 1000 });
    expect(h.store.getName(CONTACT)?.marca).not.toBe(RELOJ);
  });

  it("(b) un mensaje propio (fromMe) con pushName no genera observación: su pushName es el nuestro, no el del contacto", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "P1", fromMe: true, seconds: SEG_A, pushName: "Nuestro nombre", message: { conversation: "desde el teléfono" } }),
          // Control: un mensaje entrante de otro contacto sí genera observación.
          waMessage({ id: "N2", jid: OTRO, seconds: SEG_A, pushName: "Beto Prueba", message: { conversation: "hola" } }),
        ],
      }),
    );

    expect(h.store.getName(OTRO)).toMatchObject({ name: "Beto Prueba", rango: 1, marca: SEG_A * 1000 });
    expect(h.store.getName(CONTACT)).toBeNull();
  });

  it("(c) un pushName que no es nombre real (número, @handle, vacío o solo espacios) no genera observación", () => {
    const h = makeHarness();
    const NUMERO = "5215500000004@s.whatsapp.net";
    const HANDLE = "5215500000005@s.whatsapp.net";
    const VACIO = "5215500000006@s.whatsapp.net";
    const ESPACIOS = "5215500000007@s.whatsapp.net";
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "X1", jid: NUMERO, seconds: SEG_A, pushName: "5215500000009", message: { conversation: "a" } }),
          waMessage({ id: "X2", jid: HANDLE, seconds: SEG_A, pushName: "@usuario.prueba", message: { conversation: "b" } }),
          { ...waMessage({ id: "X3", jid: VACIO, seconds: SEG_A, message: { conversation: "c" } }), pushName: "" },
          waMessage({ id: "X4", jid: ESPACIOS, seconds: SEG_A, pushName: "   ", message: { conversation: "d" } }),
          // Control: un nombre real de otro contacto sí se guarda.
          waMessage({ id: "X5", jid: OTRO, seconds: SEG_A, pushName: "Beto Prueba", message: { conversation: "e" } }),
        ],
      }),
    );

    expect(h.store.getName(OTRO)).toMatchObject({ name: "Beto Prueba" });
    expect(h.store.getName(NUMERO)).toBeNull();
    expect(h.store.getName(HANDLE)).toBeNull();
    expect(h.store.getName(VACIO)).toBeNull();
    expect(h.store.getName(ESPACIOS)).toBeNull();
  });

  it("(c2) un mensaje sin hora válida no genera observación: su nombre no se fecha por recepción (D69)", () => {
    const h = makeHarness();
    const SIN_HORA = "5215500000008@s.whatsapp.net";
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "T1", jid: SIN_HORA, seconds: 0, pushName: "Sin hora", message: { conversation: "a" } }),
          // Control: con hora válida, la observación lleva la hora del mensaje.
          waMessage({ id: "T2", jid: OTRO, seconds: SEG_A, pushName: "Beto Prueba", message: { conversation: "b" } }),
        ],
      }),
    );

    expect(h.store.getName(OTRO)).toMatchObject({ name: "Beto Prueba", marca: SEG_A * 1000 });
    expect(h.store.getName(SIN_HORA)).toBeNull();
  });

  it("(c3) un estado (status@broadcast) no genera observación, aunque lleve pushName (D4)", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({
            id: "S1",
            jid: "status@broadcast",
            participant: PARTICIPANTE_2,
            seconds: SEG_A,
            pushName: "Estado Prueba",
            message: { conversation: "s" },
          }),
          // Control: un mensaje entrante individual sí genera observación.
          waMessage({ id: "S2", jid: OTRO, seconds: SEG_A, pushName: "Beto Prueba", message: { conversation: "t" } }),
        ],
      }),
    );

    expect(h.store.getName(OTRO)).toMatchObject({ name: "Beto Prueba" });
    expect(h.store.getName("status@broadcast")).toBeNull();
  });

  it("(d) dos mensajes del mismo contacto con pushName distinto gana la hora más reciente, llegue antes el viejo o el nuevo", () => {
    const mensajes = () => ({
      viejo: waMessage({ id: "D1", seconds: SEG_A, pushName: "Ana", message: { conversation: "uno" } }),
      nuevo: waMessage({ id: "D2", seconds: SEG_B, pushName: "Ana Pérez", message: { conversation: "dos" } }),
    });
    const llegaViejoPrimero = makeHarness();
    const { viejo: v1, nuevo: n1 } = mensajes();
    llegaViejoPrimero.service.captureSync(syncBatch({ messages: [v1] }));
    llegaViejoPrimero.service.captureSync(syncBatch({ messages: [n1] }));
    const llegaNuevoPrimero = makeHarness();
    const { viejo: v2, nuevo: n2 } = mensajes();
    llegaNuevoPrimero.service.captureSync(syncBatch({ messages: [n2] }));
    llegaNuevoPrimero.service.captureSync(syncBatch({ messages: [v2] }));

    const esperado = { name: "Ana Pérez", source: "push_name", rango: 1, marca: SEG_B * 1000 };
    expect(llegaViejoPrimero.store.getName(CONTACT)).toEqual(esperado);
    expect(llegaNuevoPrimero.store.getName(CONTACT)).toEqual(esperado);
  });

  it("(e) la agenda guardada (rango 3) gana a un pushName de mensaje más reciente", () => {
    const h = makeHarness();
    h.service.captureContacts([{ jid: CONTACT, name: "Ana agenda", source: "address_book", marca: RELOJ }]);
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "E1", seconds: SEG_B, pushName: "Ana Pérez", message: { conversation: "hola" } }),
          // Control: sin agenda, el pushName de otro contacto sí se guarda.
          waMessage({ id: "E2", jid: OTRO, seconds: SEG_B, pushName: "Beto Prueba", message: { conversation: "hola" } }),
        ],
      }),
    );

    expect(h.store.getName(OTRO)).toMatchObject({ name: "Beto Prueba", rango: 1 });
    expect(h.store.getName(CONTACT)).toEqual({ name: "Ana agenda", source: "address_book", rango: 3, marca: RELOJ });
  });
});

describe("historial: en un grupo el pushName es del participante, no del grupo (DP2 regla 3, unidad 2e)", () => {
  it("(f) un mensaje de grupo con participant y pushName: la observación es para el participante y el grupo no recibe nombre", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({
            id: "G1",
            jid: GROUP,
            participant: PARTICIPANTE,
            seconds: SEG_A,
            pushName: "Carla Prueba",
            message: { conversation: "hola" },
          }),
        ],
      }),
    );

    expect(h.store.getName(PARTICIPANTE)).toEqual({ name: "Carla Prueba", source: "push_name", rango: 1, marca: SEG_A * 1000 });
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(f2) un mensaje de grupo sin participant no genera observación, aunque lleve pushName", () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        messages: [
          waMessage({ id: "G2", jid: GROUP, seconds: SEG_A, pushName: "Sin participante", message: { conversation: "hola" } }),
          // Control: con participant sí genera observación, para el participante.
          waMessage({
            id: "G3",
            jid: GROUP,
            participant: PARTICIPANTE_2,
            seconds: SEG_A,
            pushName: "Dani Prueba",
            message: { conversation: "hola" },
          }),
        ],
      }),
    );

    expect(h.store.getName(PARTICIPANTE_2)).toMatchObject({ name: "Dani Prueba", rango: 1 });
    expect(h.store.getName(GROUP)).toBeNull();
  });

  it("(f3) el nombre del grupo no cambia por el pushName de sus mensajes: sale su nombre de chat, con rango 2", async () => {
    const h = makeHarness();
    h.service.captureSync(
      syncBatch({
        chats: [{ id: GROUP, name: "Grupo Prueba" }],
        messages: [
          waMessage({
            id: "G4",
            jid: GROUP,
            participant: PARTICIPANTE,
            seconds: SEG_B,
            pushName: "Carla Prueba",
            message: { conversation: "hola" },
          }),
        ],
      }),
    );
    await h.service.drain();

    // Control: el participante sí tiene su observación; el grupo sigue con su propio nombre.
    expect(h.store.getName(PARTICIPANTE)).toMatchObject({ name: "Carla Prueba", rango: 1 });
    expect(h.store.getChat(GROUP)).toMatchObject({ displayName: "Grupo Prueba" });
    expect(h.core.posted.find((e) => e.providerMessageId === "G4")).toMatchObject({
      chatDisplayName: "Grupo Prueba",
      chatDisplayNameRango: 2,
      senderDisplayName: "Carla Prueba",
    });
  });
});
