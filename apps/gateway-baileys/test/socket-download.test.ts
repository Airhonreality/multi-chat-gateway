import { beforeEach, describe, expect, it, vi } from "vitest";

const { descargar } = vi.hoisted(() => ({ descargar: vi.fn(async (..._args: unknown[]) => Buffer.from("contenido")) }));

vi.mock("@whiskeysockets/baileys", async (importOriginal) => {
  const original = await importOriginal<typeof import("@whiskeysockets/baileys")>();
  return { ...original, downloadMediaMessage: descargar };
});

import { BaileysClient } from "../src/socket";

/** Cliente con un socket simulado abierto: no hace falta conectar con WhatsApp para probar la descarga. */
function clienteConectado(): BaileysClient {
  const cliente = new BaileysClient("sesion-de-prueba", {} as never);
  const interno = cliente as unknown as { socket: unknown; open: boolean };
  interno.socket = { updateMediaMessage: vi.fn() };
  interno.open = true;
  return cliente;
}

beforeEach(() => descargar.mockClear());

describe("BaileysClient.downloadMedia", () => {
  it("pasa la señal de cancelación a la descarga HTTP de Baileys", async () => {
    const cliente = clienteConectado();
    const signal = new AbortController().signal;

    await cliente.downloadMedia({ key: { id: "M1" } } as never, signal);

    const opciones = descargar.mock.calls[0]?.[2] as { options?: { signal?: AbortSignal } };
    expect(opciones.options?.signal).toBe(signal);
  });

  it("sin señal, la descarga se hace igual y no lleva señal", async () => {
    const cliente = clienteConectado();

    await cliente.downloadMedia({ key: { id: "M2" } } as never);

    const opciones = descargar.mock.calls[0]?.[2] as { options?: { signal?: AbortSignal } };
    expect(opciones.options?.signal).toBeUndefined();
  });
});
