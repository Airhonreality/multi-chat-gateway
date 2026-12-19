/**
 * Script de un solo uso: actualiza solo organizationId y channelId de gateway.json (cifrado).
 * Lee y escribe con el mismo módulo que usa el gateway (src/pairing.ts). No toca gatewayId, sharedSecret
 * ni encryptionKey, y no genera ni pide QR.
 *
 * Uso: node --import tsx ... (o ./node_modules/.bin/tsx) scripts/one-off-identidad-org-canal.ts <dataDir>
 * No imprime secretos: solo muestra hashes SHA-256 truncados de los campos sensibles.
 */
import { createHash } from "node:crypto";
import path from "node:path";
import { readStoredConfig, writeStoredConfig, storedConfigPath } from "../src/pairing";

const NUEVA_ORGANIZACION = "1179ca26-c57d-401f-8cb9-8eb41ef37bab";
const NUEVO_CANAL = "d12604a7-dd1e-47a2-bd9b-a0b97890c0f3";

function hash(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 16);
}

const dataDir = path.resolve(process.argv[2] ?? "");
if (!process.argv[2]) throw new Error("Falta el directorio de datos como argumento");

const antes = readStoredConfig(dataDir);
if (antes === null) throw new Error(`No existe ${storedConfigPath(dataDir)}`);

const esperado = {
  gatewayId: hash(antes.gatewayId),
  sharedSecret: hash(antes.sharedSecret),
  encryptionKey: hash(antes.encryptionKey),
  appUrl: antes.appUrl,
};

console.log(`antes: org=${antes.organizationId} canal=${antes.channelId}`);

writeStoredConfig(dataDir, {
  ...antes,
  organizationId: NUEVA_ORGANIZACION,
  channelId: NUEVO_CANAL,
});

const despues = readStoredConfig(dataDir);
if (despues === null) throw new Error("Relectura vacía tras escribir");

const ok =
  hash(despues.gatewayId) === esperado.gatewayId &&
  hash(despues.sharedSecret) === esperado.sharedSecret &&
  hash(despues.encryptionKey) === esperado.encryptionKey &&
  despues.appUrl === esperado.appUrl &&
  despues.organizationId === NUEVA_ORGANIZACION &&
  despues.channelId === NUEVO_CANAL;

console.log(`despues: org=${despues.organizationId} canal=${despues.channelId}`);
console.log(`hashes gatewayId/sharedSecret/encryptionKey y appUrl iguales: ${ok ? "SI" : "NO"}`);
if (!ok) {
  process.exitCode = 1;
  throw new Error("La verificación falló: revisar gateway.json antes de arrancar el gateway");
}
