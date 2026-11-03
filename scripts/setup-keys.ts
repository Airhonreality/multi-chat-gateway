import { z } from "zod";

export const setupKeysSchema = z.object({
  ENCRYPTION_MASTER_KEY: z.string().min(1),
  AUTH_SECRET: z.string().min(1),
  SETUP_TOKEN: z.string().min(1),
});

export function generateDevKeys() {
  return {
    ENCRYPTION_MASTER_KEY: Buffer.from("development-master-key-32-bytes-!!").toString("base64"),
    AUTH_SECRET: "dev-auth-secret-do-not-use-in-production",
    SETUP_TOKEN: "dev-setup-token",
  };
}

if (require.main === module) {
  console.log(JSON.stringify(generateDevKeys(), null, 2));
}
