import { loadConfig } from "./config";
import { logger } from "./logger";
import { SessionVault } from "./vault";
import { BaileysClient } from "./socket";
import { CoreClient } from "./protocol";
import { Gateway } from "./gateway";
import { createServer } from "./server";

async function main(): Promise<void> {
  const config = loadConfig();
  const vault = new SessionVault(config.sessionDir, config.sessionFile, config.encryptionKey);
  const client = new BaileysClient(config.sessionDir, vault);
  const core = new CoreClient(config.appUrl, config.gatewayId, config.sharedSecret);
  const gateway = new Gateway(config, logger, client, core, vault);

  gateway.run();

  const server = createServer(gateway);
  server.listen(config.port, () => {
    logger.info({ port: config.port, gatewayId: config.gatewayId }, "gateway.listening");
  });

  const shutdown = async () => {
    await client.stop();
    server.close(() => process.exit(0));
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error) => {
  logger.error({ error: String(error) }, "gateway.fatal");
  process.exit(1);
});
