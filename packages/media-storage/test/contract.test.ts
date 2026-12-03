import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe } from "vitest";
import { FsMediaStorage, S3MediaStorage } from "../src/index";
import { contractTests, type ContractSubject } from "./helpers/contract";
import { createFakeS3 } from "./helpers/fake-s3";

const SECRET = "contract-test-secret-0123456789abcdef";

async function createFsSubject(): Promise<ContractSubject> {
  const dir = await mkdtemp(join(tmpdir(), "media-fs-contract-"));
  const adapter = new FsMediaStorage({ rootDir: dir, publicBaseUrl: "http://localhost:3000/", hmacSecret: SECRET });
  return {
    label: "FsMediaStorage",
    adapter,
    expectedMode: "local",
    supportsMultipart: false,
    cleanup: () => rm(dir, { recursive: true, force: true }),
  };
}

async function createS3Subject(): Promise<ContractSubject> {
  const fake = createFakeS3();
  const adapter = new S3MediaStorage({ bucket: "contract-bucket", client: fake.client });
  return {
    label: "S3MediaStorage (S3 simulado)",
    adapter,
    expectedMode: "direct",
    supportsMultipart: true,
    abortUpload: (objectKey, uploadId) => adapter.abortUpload(objectKey, uploadId),
    cleanup: async () => {
      fake.client.destroy();
    },
  };
}

/** Mismo contrato para los dos adaptadores. El S3 real (MinIO/R2) está en s3-integration.test.ts. */
const SUBJECTS = [
  { label: "FsMediaStorage", create: createFsSubject },
  { label: "S3MediaStorage (S3 simulado)", create: createS3Subject },
];

describe.each(SUBJECTS)("contrato MediaStorage: $label", ({ create }) => {
  contractTests(create);
});
