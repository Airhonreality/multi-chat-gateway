/*
 * Proceso de prueba del apagado. Lo lanza test/apagado-proceso.test.ts con `node --import tsx`.
 *
 * Replica el cableado de src/index.ts (historial, cliente, captura, almacén y servidor HTTP) con stubs para lo que
 * necesita conexión real (Baileys, SQLite). El cliente stub lanza en stop() a propósito. Una ruta del servidor nunca
 * termina su respuesta, así que deja una conexión HTTP en curso: `server.close` no terminaría sin cortarla.
 */
import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { crearApagado } from "../src/apagado";
import { RawCaptureSession } from "../src/raw-capture-session";

const registrar = (nivel: string) => (obj: object, msg?: string) => {
  process.stdout.write(`${JSON.stringify({ nivel, ...obj, msg })}\n`);
};
const logger = { info: registrar("info"), warn: registrar("warn"), error: registrar("error") };

const rawCapture = new RawCaptureSession({ sessionId: "gw-apagado", env: process.env, logger, pollMs: 50 });
const historial = { stop: () => undefined };
const almacen = { close: () => undefined };
const cliente = {
  stop: async (): Promise<void> => {
    throw new Error("client.stop fallo a proposito");
  },
};
const probeTimer = setInterval(() => undefined, 2_000);
probeTimer.unref();

const servidor = createServer((req, res) => {
  if (req.url === "/colgado") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.write("inicio\n");
    return;
  }
  res.end("ok");
});

const apagar = crearApagado({
  pasos: [
    {
      nombre: "historial",
      ejecutar: () => {
        clearInterval(probeTimer);
        historial.stop();
      },
    },
    { nombre: "cliente", ejecutar: () => cliente.stop() },
    { nombre: "captura", ejecutar: () => rawCapture.close() },
    { nombre: "almacen", ejecutar: () => almacen.close() },
  ],
  servidor,
  logger,
  salir: (codigo) => process.exit(codigo),
});

const socket = new EventEmitter();
rawCapture.onSocket(socket, {});
socket.emit("connection.update", { connection: "connecting" });
socket.emit("creds.update", { registrationId: 1 });
socket.emit("chats.upsert", [{ id: "34600111222@s.whatsapp.net" }]);

// Igual que src/index.ts: un rechazo sin capturar se registra y el proceso sigue.
process.on("unhandledRejection", (reason) => {
  process.stdout.write(`${JSON.stringify({ nivel: "error", msg: "gateway.unhandled_rejection", error: String(reason) })}\n`);
});
process.on("SIGTERM", () => void apagar("SIGTERM"));
process.on("SIGINT", () => void apagar("SIGINT"));

servidor.listen(0, "127.0.0.1", () => {
  const puerto = (servidor.address() as AddressInfo).port;
  const esperarCaptura = () => {
    if (rawCapture.state === "capturing") {
      process.stdout.write(`LISTO ${puerto}\n`);
      return;
    }
    setTimeout(esperarCaptura, 20);
  };
  esperarCaptura();
});
