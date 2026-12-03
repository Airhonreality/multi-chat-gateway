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
import { ensurePaired } from "./pairing";

async function main(): Promise<void> {
  const paired = await ensurePaired(process.env, process.env.GATEWAY_DATA_DIR ?? "./data");
  if (paired === "paired") logger.info({}, "gateway.paired");
  const config = loadConfig();
  const vault = new SessionVault(config.sessionDir, config.sessionFile, config.encryptionKey);
  const client = new BaileysClient(config.sessionDir, vault, {}, config.history.enabled);
  const core = new CoreClient(config.appUrl, config.gatewayId, config.sharedSecret);
  const store = new HistoryStore(path.join(config.dataDir, "history.sqlite"));
  const history = new HistoryService({
    store,
    core,
    net: client,
    uploader: createFetchUploader(),
    config: config.history,
    organizationId: config.organizationId,
    channelId: config.channelId,
    logger,
  });
  const gateway = new Gateway(config, logger, client, core, vault, history);

  gateway.run();

  const server = createServer(gateway, { controlToken: config.controlToken, history });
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

  const shutdown = async () => {
    history.stop();
    await client.stop();
    store.close();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  logger.error({ error: String(error) }, "gateway.fatal");
  process.exit(1);
});
