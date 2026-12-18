import { describe, expect, it, vi } from "vitest";
import { crearApagado, type ServidorCerrable } from "../src/apagado";

const registro = () => ({ info: vi.fn(), error: vi.fn() });
const pausa = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Servidor como uno con keep-alive abierto: `close` no termina hasta que se cortan sus conexiones. */
function servidorConConexionAbierta(orden: string[]): ServidorCerrable {
  let alCerrar: ((error?: Error) => void) | undefined;
  return {
    close: (callback) => {
      orden.push("close");
      alCerrar = callback;
    },
    closeAllConnections: () => {
      orden.push("closeAllConnections");
      alCerrar?.();
    },
  };
}

describe("crearApagado", () => {
  it("ejecuta los pasos en orden, cierra el servidor y sale con 0", async () => {
    const orden: string[] = [];
    const log = registro();
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [
        { nombre: "historial", ejecutar: () => void orden.push("historial") },
        { nombre: "cliente", ejecutar: async () => void orden.push("cliente") },
        { nombre: "captura", ejecutar: async () => void orden.push("captura") },
        { nombre: "almacen", ejecutar: () => void orden.push("almacen") },
      ],
      servidor: {
        close: (callback) => {
          orden.push("servidor");
          callback?.();
        },
      },
      logger: log,
      salir,
    });

    await apagar("SIGTERM");

    expect(orden).toEqual(["historial", "cliente", "captura", "almacen", "servidor"]);
    expect(log.info).toHaveBeenCalledWith(expect.objectContaining({ signal: "SIGTERM" }), "gateway.shutdown_requested");
    expect(salir).toHaveBeenCalledTimes(1);
    expect(salir).toHaveBeenCalledWith(0);
  });

  it("un paso que lanza (síncrono o asíncrono) no impide los siguientes y queda registrado", async () => {
    const orden: string[] = [];
    const log = registro();
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [
        { nombre: "historial", ejecutar: () => void orden.push("historial") },
        {
          nombre: "cliente",
          ejecutar: () => {
            throw new Error("stop roto");
          },
        },
        {
          nombre: "captura",
          ejecutar: async () => {
            orden.push("captura");
            throw new Error("captura rota");
          },
        },
        { nombre: "almacen", ejecutar: () => void orden.push("almacen") },
      ],
      servidor: {
        close: (callback) => {
          orden.push("servidor");
          callback?.();
        },
      },
      logger: log,
      salir,
    });

    await apagar("SIGTERM");

    expect(orden).toEqual(["historial", "captura", "almacen", "servidor"]);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ paso: "cliente", error: expect.stringContaining("stop roto") }),
      "gateway.shutdown_step_failed",
    );
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ paso: "captura" }),
      "gateway.shutdown_step_failed",
    );
    expect(salir).toHaveBeenCalledWith(0);
  });

  it("corta las conexiones que siguen abiertas tras pedir el cierre del servidor, si no el proceso no sale", async () => {
    const orden: string[] = [];
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [],
      servidor: servidorConConexionAbierta(orden),
      logger: registro(),
      salir,
    });

    await apagar("SIGTERM");

    expect(orden).toEqual(["close", "closeAllConnections"]);
    expect(salir).toHaveBeenCalledWith(0);
  });

  it("un paso que no termina se corta al cabo del límite y el apagado sigue con el resto", async () => {
    const orden: string[] = [];
    const log = registro();
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [
        { nombre: "cliente", ejecutar: () => new Promise<void>(() => undefined) },
        { nombre: "captura", ejecutar: () => void orden.push("captura") },
      ],
      servidor: {
        close: (callback) => {
          orden.push("servidor");
          callback?.();
        },
      },
      logger: log,
      salir,
      limitePasoMs: 50,
    });

    await apagar("SIGTERM");

    expect(orden).toEqual(["captura", "servidor"]);
    expect(log.error).toHaveBeenCalledWith(
      expect.objectContaining({ paso: "cliente", error: expect.stringContaining("agotado") }),
      "gateway.shutdown_step_failed",
    );
    expect(salir).toHaveBeenCalledWith(0);
  });

  it("si el apagado se cuelga del todo, la salida forzada termina el proceso una sola vez y lo registra", async () => {
    const log = registro();
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [{ nombre: "captura", ejecutar: () => new Promise<void>(() => undefined) }],
      servidor: {
        close: (callback) => callback?.(),
      },
      logger: log,
      salir,
      limitePasoMs: 300,
      limiteTotalMs: 50,
    });

    void apagar("SIGTERM");
    await vi.waitFor(() => expect(salir).toHaveBeenCalledWith(0), { timeout: 2000 });
    await pausa(400);

    expect(salir).toHaveBeenCalledTimes(1);
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ limiteTotalMs: 50 }), "gateway.shutdown_forced");
  });

  it("una segunda señal no repite el apagado", async () => {
    const cliente = vi.fn();
    const salir = vi.fn();
    const apagar = crearApagado({
      pasos: [{ nombre: "cliente", ejecutar: cliente }],
      servidor: { close: (callback) => callback?.() },
      logger: registro(),
      salir,
    });

    await Promise.all([apagar("SIGTERM"), apagar("SIGINT")]);

    expect(cliente).toHaveBeenCalledTimes(1);
    expect(salir).toHaveBeenCalledTimes(1);
  });
});
