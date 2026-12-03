import { describe } from "vitest";
import { S3MediaStorage } from "../src/index";
import { contractTests, type ContractSubject } from "./helpers/contract";

/**
 * Integración real contra MinIO o Cloudflare R2. Se omite si no hay `MEDIA_S3_TEST_ENDPOINT`.
 *
 * Variables:
 *   MEDIA_S3_TEST_ENDPOINT, MEDIA_S3_TEST_BUCKET, MEDIA_S3_TEST_ACCESS_KEY_ID,
 *   MEDIA_S3_TEST_SECRET_ACCESS_KEY, opcional MEDIA_S3_TEST_REGION (defecto `auto`).
 * Usa claves aleatorias y limpia lo que crea; aun así, apúntalo a un bucket de pruebas.
 */
const endpoint = process.env.MEDIA_S3_TEST_ENDPOINT;

describe.skipIf(!endpoint)("S3MediaStorage contra servidor real (MinIO/R2)", () => {
  contractTests(async (): Promise<ContractSubject> => {
    const adapter = new S3MediaStorage({
      bucket: requiredEnv("MEDIA_S3_TEST_BUCKET"),
      connection: {
        endpoint: requiredEnv("MEDIA_S3_TEST_ENDPOINT"),
        region: process.env.MEDIA_S3_TEST_REGION ?? "auto",
        accessKeyId: requiredEnv("MEDIA_S3_TEST_ACCESS_KEY_ID"),
        secretAccessKey: requiredEnv("MEDIA_S3_TEST_SECRET_ACCESS_KEY"),
        forcePathStyle: true,
      },
    });
    return {
      label: "S3MediaStorage (real)",
      adapter,
      expectedMode: "direct",
      supportsMultipart: true,
      abortUpload: (objectKey, uploadId) => adapter.abortUpload(objectKey, uploadId),
      cleanup: async () => undefined,
    };
  });
});

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Falta ${name} para la prueba de integración de S3`);
  return value;
}
