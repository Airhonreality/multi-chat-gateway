import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type S3ClientResolvedConfig,
  type ServiceInputTypes,
  type ServiceOutputTypes,
} from "@aws-sdk/client-s3";
import { mockClient, type AwsStub } from "aws-sdk-client-mock";

/**
 * Bucket S3 en memoria para tests. Intercepta los comandos del cliente real (sin red).
 * Las URLs presignadas se calculan localmente con las credenciales falsas de abajo.
 */
export interface FakeS3 {
  client: S3Client;
  /** Stub de aws-sdk-client-mock: permite inspeccionar los comandos enviados. */
  mock: AwsStub<ServiceInputTypes, ServiceOutputTypes, S3ClientResolvedConfig>;
  objects: Map<string, Uint8Array>;
  uploads: Map<string, string>;
  abortedUploads: string[];
}

export const FAKE_S3_ENDPOINT = "https://bucket.fake-r2.example.test";

export function createFakeS3(): FakeS3 {
  const client = new S3Client({
    region: "auto",
    endpoint: FAKE_S3_ENDPOINT,
    forcePathStyle: false,
    credentials: { accessKeyId: "test-access-key", secretAccessKey: "test-secret-key" },
  });
  const mock = mockClient(client);
  const objects = new Map<string, Uint8Array>();
  const uploads = new Map<string, string>();
  const abortedUploads: string[] = [];
  let uploadCounter = 0;

  mock.on(HeadObjectCommand).callsFake(async (input) => {
    const body = objects.get(input.Key ?? "");
    if (!body) throw Object.assign(new Error("Not Found"), { name: "NotFound", $metadata: { httpStatusCode: 404 } });
    return { ContentLength: body.byteLength };
  });

  mock.on(GetObjectCommand).callsFake(async (input) => {
    const body = objects.get(input.Key ?? "");
    if (!body) throw Object.assign(new Error("The specified key does not exist."), { name: "NoSuchKey", $metadata: { httpStatusCode: 404 } });
    // Forma mínima compatible con `transformToByteArray` del SDK.
    return { Body: { transformToByteArray: async () => body } as never };
  });

  mock.on(PutObjectCommand).callsFake(async (input) => {
    objects.set(input.Key ?? "", toBytes(input.Body));
    return {};
  });

  mock.on(DeleteObjectCommand).callsFake(async (input) => {
    objects.delete(input.Key ?? "");
    return {};
  });

  mock.on(CreateMultipartUploadCommand).callsFake(async (input) => {
    uploadCounter++;
    const uploadId = `fake-upload-${uploadCounter}`;
    uploads.set(uploadId, input.Key ?? "");
    return { UploadId: uploadId };
  });

  mock.on(CompleteMultipartUploadCommand).callsFake(async (input) => {
    const id = input.UploadId ?? "";
    if (!uploads.has(id)) throw Object.assign(new Error("NoSuchUpload"), { name: "NoSuchUpload", $metadata: { httpStatusCode: 404 } });
    uploads.delete(id);
    // Las partes reales no pasan por el cliente (van con URL presignada); aquí basta con materializar el objeto.
    objects.set(input.Key ?? "", new Uint8Array(0));
    return {};
  });

  mock.on(AbortMultipartUploadCommand).callsFake(async (input) => {
    const id = input.UploadId ?? "";
    uploads.delete(id);
    abortedUploads.push(id);
    return {};
  });

  return { client, mock, objects, uploads, abortedUploads };
}

function toBytes(body: unknown): Uint8Array {
  if (body instanceof Uint8Array) return new Uint8Array(body);
  if (typeof body === "string") return new TextEncoder().encode(body);
  throw new Error("Cuerpo no soportado en el fake S3");
}
