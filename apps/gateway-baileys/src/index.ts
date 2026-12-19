import * as path from "node:path";
import { loadConfig } from "./config";
import { logger } from "./logger";
import { SessionVault } from "./vault";
import { BaileysClient } from "./socket";
import { CoreClient } from "./protocol";
import { Gateway } from "./gateway";
import { createServer } from "./server";
import { HistoryStore } from "./history/store";
import { HistoryService } from "./history/service";
import { createFetchUploader } from "./history/media";
import { takeProbeCommand } from "./history/probe";
import { ensurePaired } from "./pairing";
import { ensureDevicePaired } from "./device-pairing";
import { RawCaptureSession } from "./raw-capture-session";
import { crearApagado } from "./apagado";
import { prepararTokenQr } from "./qr-token";

async function main(): Promise<void> {
  const dataDir = process.env.GATEWAY_DATA_DIR ?? "./data";
  const paired = await ensurePaired(process.env, dataDir);
  if (paired === "paired") logger.info({}, "gateway.paired");
  // Sin configuración ni código legado: el alta es por código de dispositivo (ADR-017). Espera a la aprobación.
  if (paired === "none" && (await ensureDevicePaired(process.env, dataDir)) === "device-paired") {
    logger.info({}, "gateway.device_paired");
  }
  const config = loadConfig();
  const vault = new SessionVault(config.sessionDir, config.sessionFile, config.encryptionKey);
  const client = new BaileysClient(config.sessionDir, vault, {}, config.history.enabled, () => store.isEmpty());
  // Captura cruda de la primera conexión (solo mientras la sesión no esté vinculada). Ver docs/gateway-captura-primera-conexion.md.
  const rawCapture = new RawCaptureSession({ sessionId: config.gatewayId, env: process.env, logger });
  client.handlers.onSocket = (source, creds) => rawCapture.onSocket(source, creds);
  const core = new CoreClient(config.appUrl, config.gatewayId, config.sharedSecret);
  const historyFile = path.join(config.dataDir, "history.sqlite");
  const store = new HistoryStore(historyFile);
  const history = new HistoryService({
    store,
    historyFile,
    core,
    net: client,
    uploader: createFetchUploader(config.history.uploadTimeoutMs),
    config: config.history,
    organizationId: config.organizationId,
    channelId: config.channelId,
    logger,
  });
  const gateway = new Gateway(config, logger, client, core, vault, history);

  gateway.run();

  // Sonda controlada de historial (diagnóstico): se pide con un fichero de comandos en el estado local
  // (`<dataDir>/history-probe.json`). Sin puertos nuevos ni rutas públicas. Ver src/history/probe.ts.
  const probeFile = path.join(config.dataDir, "history-probe.json");
  const probeTimer = setInterval(() => {
    takeProbeCommand(probeFile, (request) => history.requestProbe(request), logger).catch((error) =>
      logger.warn({ error: String(error) }, "history.probe_command_failed"),
    );
  }, 2_000);
  probeTimer.unref();

  // Token de la ruta del QR: secreto nuevo en cada arranque, escrito 0600 en la carpeta de datos (qr-token.ts).
  // Si no se puede escribir, esa ruta responde 503; el gateway sigue funcionando.
  const qrToken = prepararTokenQr(config.dataDir, logger);
  const server = createServer(gateway, { controlToken: config.controlToken, qrToken, history });
  // Sin token de control, el servidor solo escucha en loopback (plan §13.2).
  const onListening = (): void => {
    logger.info(
      { port: config.port, gatewayId: config.gatewayId, controlEnabled: config.controlToken !== null },
      "gateway.listening",
    );
  };
  if (config.controlToken === null) {
    server.listen(config.port, "127.0.0.1", onListening);
  } else {
    server.listen(config.port, onListening);
  }

  // Apagado ordenado (src/apagado.ts): cada paso aislado, conexiones HTTP cortadas y salida forzada a los 8 s.
  const shutdown = crearApagado({
    pasos: [
      {
        nombre: "historial",
        ejecutar: () => {
          clearInterval(probeTimer);
          history.stop();
        },
      },
      { nombre: "cliente", ejecutar: () => client.stop() },
      { nombre: "captura", ejecutar: () => rawCapture.close() },
      { nombre: "almacen", ejecutar: () => store.close() },
    ],
    servidor: server,
    logger,
    salir: (codigo) => process.exit(codigo),
  });
  // Un error de Baileys sin capturar (p. ej. "Timed Out") no debe tumbar el gateway: se registra y sigue.
  process.on("unhandledRejection", (reason) => {
    console.error(JSON.stringify({ level: 50, msg: "gateway.unhandled_rejection", error: String(reason) }));
  });
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((error) => {
  logger.error({ error: String(error) }, "gateway.fatal");
  process.exit(1);
});
