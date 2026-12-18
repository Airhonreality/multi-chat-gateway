import { EventEmitter } from "node:events";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BufferJSON } from "@whiskeysockets/baileys";
import { createHash } from "node:crypto";
import { escribirCheckpoint, ultimoCheckpoint } from "../src/raw-capture";
import {
  CAPTURE_FILE_NAME,
  CaptureWriter,
  MANIFEST_FILE_NAME,
  RawCaptureError,
  attachRawCapture,
  copiaFria,
  decodeRecordLine,
  encodePayload,
  encodeRecordLine,
  readCaptureManifest,
  sha256File,
} from "../src/raw-capture";

const WORK = path.join(homedir(), ".cache", "mcg-work");
const NAME = "2026-12-18-primera-conexion";
const JID = "34600111222@s.whatsapp.net";

const roots: string[] = [];
beforeEach(() => {
  mkdirSync(WORK, { recursive: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmTree(root);
});

/** Borra un árbol aunque tenga directorios de solo lectura (copias frías). */
function rmTree(target: string): void {
  if (!existsSync(target)) return;
  if (lstatSync(target).isDirectory()) {
    chmodSync(target, 0o755);
    for (const name of readdirSync(target)) rmTree(path.join(target, name));
  }
  rmSync(target, { recursive: true, force: true });
}

function tempRoot(): string {
  const root = mkdtempSync(path.join(WORK, "raw-capture-"));
  roots.push(root);
  return root;
}

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

/** Eventos con la forma de los de Baileys: Buffers, Long, listas y objetos anidados. */
function muestra(): Array<[string, unknown]> {
  return [
    ["connection.update", { connection: "connecting", receivedPendingNotifications: false }],
    [
      "creds.update",
      { noiseKey: { private: Buffer.from("clave-privada"), public: Buffer.from([1, 2, 3]) }, registrationId: 4242 },
    ],
    [
      "messaging-history.set",
      {
        chats: [{ id: JID, name: "Ana", unreadCount: 2 }],
        contacts: [{ id: JID, notify: "Ana" }],
        messages: [
          {
            key: { remoteJid: JID, id: "A1", fromMe: false },
            messageTimestamp: { low: 1734520000, high: 0, unsigned: true },
            message: { conversation: "hola" },
            messageSecret: Buffer.from([0, 1, 2, 254, 255]),
          },
        ],
        isLatest: false,
        syncType: 2,
      },
    ],
    ["messaging-history.status", { syncType: 2, status: "complete", explicit: true }],
    ["chats.upsert", [{ id: JID, conversationTimestamp: 1734520000 }]],
    ["chats.update", [{ id: JID, unreadCount: 0 }]],
    ["lid-mapping.update", { lid: "123456@lid", pn: JID }],
    ["chats.delete", [JID]],
    ["contacts.upsert", [{ id: JID, notify: "Ana" }]],
    ["contacts.update", [{ id: JID, imgUrl: null }]],
    ["messages.upsert", { messages: [{ key: { remoteJid: JID, id: "B2", fromMe: true } }], type: "notify" }],
    ["messages.update", [{ key: { remoteJid: JID, id: "B2", fromMe: true }, update: { status: 3 } }]],
    [
      "messages.media-update",
      [{ key: { remoteJid: JID, id: "B2" }, media: { ciphertext: Buffer.from([9, 9]), iv: Buffer.from([7]) } }],
    ],
    ["messages.reaction", [{ key: { remoteJid: JID, id: "B2" }, reaction: { text: "👍" } }]],
    ["messages.delete", { keys: [{ remoteJid: JID, id: "A1" }] }],
    ["groups.upsert", [{ id: "120363000000@g.us", subject: "Equipo" }]],
    ["groups.update", [{ id: "120363000000@g.us", subject: "Equipo 2" }]],
    ["presence.update", { id: JID, presences: { [JID]: { lastKnownPresence: "available" } } }],
    ["messages.upsert", { messages: [{ key: { remoteJid: JID, id: "C3", fromMe: false } }], type: "append" }],
  ];
}

describe("codificación sin pérdida (BufferJSON de Baileys)", () => {
  it("reconstruye Buffers y Uint8Array con los mismos bytes tras serializar y parsear", () => {
    const original = {
      key: { remoteJid: JID, id: "3EB0A1", fromMe: false },
      messageSecret: Buffer.from([0, 1, 2, 254, 255]),
      nested: { list: [Buffer.from("hola", "utf8"), new Uint8Array([9, 8, 7])] },
      ts: 1734520000,
      big: 12345678901234567890n,
      notFinite: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      numericKeys: { 0: 1, 1: 2 },
    };

    const line = encodeRecordLine(1, "2026-12-18T10:00:00.000Z", "messages.upsert", encodePayload(original));
    expect(line).toContain('"type":"Buffer"');
    const record = decodeRecordLine(line);
    const payload = record.payload as Record<string, any>;

    expect(record.seq).toBe(1);
    expect(record.event).toBe("messages.upsert");
    expect(Buffer.isBuffer(payload.messageSecret)).toBe(true);
    expect(payload.messageSecret.equals(original.messageSecret)).toBe(true);
    expect(Buffer.isBuffer(payload.nested.list[0])).toBe(true);
    expect(payload.nested.list[0].toString("utf8")).toBe("hola");
    // Uint8Array vuelve como Buffer: los bytes son los mismos.
    expect(Buffer.from(payload.nested.list[1]).equals(Buffer.from([9, 8, 7]))).toBe(true);
    expect(payload.key).toEqual(original.key);
    expect(payload.big).toBe(12345678901234567890n);
    expect(Number.isNaN(payload.notFinite)).toBe(true);
    expect(payload.inf).toBe(Number.POSITIVE_INFINITY);
    // Un objeto con claves numéricas no se convierte en Buffer (el reviver de Baileys lo haría).
    expect(Buffer.isBuffer(payload.numericKeys)).toBe(false);
    expect(payload.numericKeys).toEqual({ 0: 1, 1: 2 });
  });

  it("conserva mensaje y nombre de un Error (p. ej. el de messages.media-update)", () => {
    const error = Object.assign(new Error("Media expired"), { output: { statusCode: 404 } });
    const payload = decodeRecordLine(encodeRecordLine(1, "t", "messages.media-update", encodePayload({ error })))
      .payload as Record<string, any>;
    expect(payload.error.name).toBe("Error");
    expect(payload.error.message).toBe("Media expired");
    expect(payload.error.output).toEqual({ statusCode: 404 });
  });

  it("el reviver de Buffers coincide con el de BufferJSON de Baileys", () => {
    const buf = Buffer.from("abc");
    const json = JSON.stringify({ b: buf }, BufferJSON.replacer);
    const restored = JSON.parse(json, BufferJSON.reviver) as { b: Buffer };
    expect(Buffer.isBuffer(restored.b)).toBe(true);
    expect(restored.b.equals(buf)).toBe(true);
  });
});

describe("CaptureWriter y attachRawCapture", () => {
  it("registra en orden todos los eventos del emisor con conteos correctos en el manifiesto", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    const emitter = new EventEmitter();
    const recibidos: string[] = [];
    emitter.on("messages.upsert", () => recibidos.push("messages.upsert"));
    const detach = attachRawCapture(emitter, writer, logger);

    const eventos = muestra();
    for (const [event, payload] of eventos) emitter.emit(event, payload);
    const manifest = await writer.complete();
    detach();

    // Los oyentes normales siguen recibiendo todo.
    expect(recibidos).toHaveLength(2);

    const lineas = readFileSync(path.join(dir, CAPTURE_FILE_NAME), "utf8").split("\n").filter((l) => l.length > 0);
    expect(lineas).toHaveLength(eventos.length);
    const registros = lineas.map((l) => decodeRecordLine(l));
    registros.forEach((registro, i) => {
      expect(registro.seq).toBe(i + 1);
      expect(registro.event).toBe(eventos[i]![0]);
      expect(typeof registro.ts).toBe("string");
      expect(Number.isNaN(Date.parse(registro.ts))).toBe(false);
    });
    // Carga idéntica a la emitida (salvo el error del media-update, que se comprueba aparte).
    registros.forEach((registro, i) => {
      if (eventos[i]![0] === "messages.media-update") return;
      expect(registro.payload).toEqual(eventos[i]![1]);
    });

    const conteos: Record<string, number> = {};
    for (const [event] of eventos) conteos[event] = (conteos[event] ?? 0) + 1;
    expect(manifest.countsByEvent).toEqual(conteos);
    expect(manifest.totalRecords).toBe(eventos.length);
    expect(manifest.lastSeq).toBe(eventos.length);
    expect(manifest.status).toBe("complete");
    expect(manifest.sessionId).toBe("gw-test");
    expect(manifest.endedAt).not.toBeNull();
    expect(manifest.sha256).toBe(await sha256File(path.join(dir, CAPTURE_FILE_NAME)));
    await expect(readCaptureManifest(dir)).resolves.toEqual(manifest);
  });

  it("un fallo de escritura no lanza excepción al emisor, se registra y los oyentes siguen recibiendo", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const writer = await CaptureWriter.open({
      dir,
      sessionId: "gw-test",
      name: NAME,
      logger,
      appendLine: async () => {
        throw new Error("ENOSPC simulado");
      },
    });
    const emitter = new EventEmitter();
    const recibidos: unknown[] = [];
    emitter.on("chats.upsert", (x: unknown) => recibidos.push(x));
    attachRawCapture(emitter, writer, logger);

    expect(() => emitter.emit("chats.upsert", [{ id: JID }])).not.toThrow();
    await expect(writer.flush()).resolves.toBeUndefined();
    expect(recibidos).toHaveLength(1);
    expect(logger.error).toHaveBeenCalled();
    expect(writer.snapshot().failedWrites).toBe(1);
    await writer.close();
  });

  it("un payload no serializable (referencia circular) no tumba la captura: queda marcado", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    const circular: Record<string, unknown> = { id: "x" };
    circular.self = circular;
    expect(() => writer.record("connection.update", circular)).not.toThrow();
    writer.record("chats.delete", [JID]);
    const manifest = await writer.complete();

    const registros = readFileSync(path.join(dir, CAPTURE_FILE_NAME), "utf8")
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => decodeRecordLine(l));
    expect(registros).toHaveLength(2);
    expect(registros[0]!.payload).toBeNull();
    expect(registros[0]!.payloadError).toMatch(/circular/i);
    expect(registros[1]!.payload).toEqual([JID]);
    expect(manifest.totalRecords).toBe(2);
    expect(logger.error).toHaveBeenCalled();
  });

  it("reanuda una captura en curso en el mismo directorio sin perder ni duplicar registros", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const primera = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    const eventos = muestra();
    for (const [event, payload] of eventos.slice(0, 5)) primera.record(event, payload);
    await primera.close();

    const antes = readCaptureManifest(dir);
    await expect(antes).resolves.toMatchObject({ status: "in_progress", totalRecords: 5, lastSeq: 5 });

    const segunda = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    for (const [event, payload] of eventos.slice(5, 8)) segunda.record(event, payload);
    const manifest = await segunda.complete();

    const registros = readFileSync(path.join(dir, CAPTURE_FILE_NAME), "utf8")
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => decodeRecordLine(l));
    expect(registros.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(registros.map((r) => r.event)).toEqual(eventos.slice(0, 8).map(([e]) => e));
    expect(manifest.totalRecords).toBe(8);
    expect(manifest.status).toBe("complete");
    expect(manifest.sha256).toBe(await sha256File(path.join(dir, CAPTURE_FILE_NAME)));
  });

  it("descarta una línea parcial final (corte a mitad de escritura) y sigue la secuencia", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const primera = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    for (const [event, payload] of muestra().slice(0, 5)) primera.record(event, payload);
    await primera.close();
    appendFileSync(path.join(dir, CAPTURE_FILE_NAME), '{"seq":6,"ts":"2026-12-');

    const segunda = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger });
    expect(logger.warn).toHaveBeenCalled();
    segunda.record("chats.delete", [JID]);
    const manifest = await segunda.complete();

    const registros = readFileSync(path.join(dir, CAPTURE_FILE_NAME), "utf8")
      .split("\n")
      .filter((l) => l.length > 0)
      .map((l) => decodeRecordLine(l));
    expect(registros.map((r) => r.seq)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(registros[5]!.event).toBe("chats.delete");
    expect(manifest.totalRecords).toBe(6);
  });

  it("no reanuda una captura de otra sesión", async () => {
    const dir = path.join(tempRoot(), NAME);
    const logger = makeLogger();
    const primera = await CaptureWriter.open({ dir, sessionId: "gw-otra", name: NAME, logger });
    await primera.close();
    await expect(CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger })).rejects.toMatchObject({
      code: "sesion_distinta",
    });
  });
});

describe("copia fría", () => {
  async function capturaCompleta(): Promise<{ root: string; dir: string; cold: string; manifestSha: string }> {
    const root = tempRoot();
    const dir = path.join(root, NAME);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    for (const [event, payload] of muestra()) writer.record(event, payload);
    const manifest = await writer.complete();
    return { root, dir, cold: path.join(root, "cold"), manifestSha: manifest.sha256 };
  }

  it("copia el JSONL y el manifiesto con sha256 igual al original y los deja en solo lectura", async () => {
    const { dir, cold, manifestSha } = await capturaCompleta();

    const copia = await copiaFria({ source: dir, coldRoot: cold, name: NAME });

    expect(copia.target).toBe(path.join(cold, NAME));
    expect(copia.sha256).toBe(manifestSha);
    const original = await sha256File(path.join(dir, CAPTURE_FILE_NAME));
    expect(await sha256File(path.join(copia.target, CAPTURE_FILE_NAME))).toBe(original);
    expect(await sha256File(path.join(copia.target, MANIFEST_FILE_NAME))).toBe(
      await sha256File(path.join(dir, MANIFEST_FILE_NAME)),
    );
    for (const file of [CAPTURE_FILE_NAME, MANIFEST_FILE_NAME]) {
      expect(statSync(path.join(copia.target, file)).mode & 0o777).toBe(0o444);
    }
    expect(statSync(copia.target).mode & 0o777).toBe(0o555);
  });

  it("no sobrescribe una captura existente: falla de forma explícita y no toca el destino", async () => {
    const { dir, cold } = await capturaCompleta();
    const destino = path.join(cold, NAME);
    mkdirSync(destino, { recursive: true });
    writeFileSync(path.join(destino, CAPTURE_FILE_NAME), "NO TOCAR");

    const error = await copiaFria({ source: dir, coldRoot: cold, name: NAME }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(RawCaptureError);
    expect((error as RawCaptureError).code).toBe("destino_existe");
    expect(readFileSync(path.join(destino, CAPTURE_FILE_NAME), "utf8")).toBe("NO TOCAR");
    expect(readdirSync(destino)).toEqual([CAPTURE_FILE_NAME]);
  });

  it("no copia una captura que sigue en curso", async () => {
    const root = tempRoot();
    const dir = path.join(root, NAME);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    writer.record("chats.delete", [JID]);
    await writer.close();

    const error = await copiaFria({ source: dir, coldRoot: path.join(root, "cold"), name: NAME }).catch((e: unknown) => e);
    expect((error as RawCaptureError).code).toBe("origen_no_completo");
    expect(existsSync(path.join(root, "cold", NAME))).toBe(false);
  });
});

describe("prefijo, cierre con operador y checkpoints", () => {
  const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

  it("prefijo devuelve bytes, último seq y sha256 del fichero en ese momento", async () => {
    const dir = path.join(tempRoot(), NAME);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    for (const [event, payload] of muestra().slice(0, 3)) writer.record(event, payload);
    const prefijo = await writer.prefijo();
    const contenido = readFileSync(path.join(dir, CAPTURE_FILE_NAME));
    expect(prefijo.bytes).toBe(contenido.length);
    expect(prefijo.lastSeq).toBe(3);
    expect(prefijo.sha256).toBe(sha(contenido));
    await writer.close();
  });

  it("complete(closedBy) deja el operador en el manifiesto", async () => {
    const dir = path.join(tempRoot(), NAME);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    writer.record("chats.delete", [JID]);
    const manifest = await writer.complete("operador-x");
    expect(manifest.closedBy).toBe("operador-x");
    await expect(readCaptureManifest(dir)).resolves.toMatchObject({ status: "complete", closedBy: "operador-x" });
  });

  it("escribirCheckpoint crea un segmento de solo lectura con sha256 correcto y metadatos", async () => {
    const root = tempRoot();
    const dir = path.join(root, NAME);
    const cold = path.join(root, "cold", `${NAME}.checkpoints`);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    for (const [event, payload] of muestra().slice(0, 4)) writer.record(event, payload);
    const prefijo = await writer.prefijo();
    const origen = path.join(dir, CAPTURE_FILE_NAME);
    const contenido = readFileSync(origen);

    const meta = await escribirCheckpoint({
      source: origen,
      coldDir: cold,
      fromBytes: 0,
      toBytes: prefijo.bytes,
      fromSeq: 0,
      toSeq: prefijo.lastSeq,
      prefixSha256: prefijo.sha256,
    });

    expect(meta.index).toBe(1);
    expect(meta.toSeq).toBe(4);
    expect(meta.records).toBe(4);
    expect(readFileSync(path.join(cold, "0001.jsonl")).equals(contenido)).toBe(true);
    expect(meta.segmentSha256).toBe(sha(contenido));
    expect(meta.prefixSha256).toBe(sha(contenido));
    expect(statSync(path.join(cold, "0001.jsonl")).mode & 0o777).toBe(0o444);
    expect(statSync(path.join(cold, "0001.json")).mode & 0o777).toBe(0o444);
    await writer.close();
  });

  it("escribirCheckpoint nunca sobrescribe: un segmento existente se respeta y el nuevo usa el índice siguiente", async () => {
    const root = tempRoot();
    const dir = path.join(root, NAME);
    const cold = path.join(root, "cold", `${NAME}.checkpoints`);
    mkdirSync(cold, { recursive: true });
    writeFileSync(path.join(cold, "0001.jsonl"), "NO TOCAR\n");
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    writer.record("chats.delete", [JID]);
    const prefijo = await writer.prefijo();

    const meta = await escribirCheckpoint({
      source: path.join(dir, CAPTURE_FILE_NAME),
      coldDir: cold,
      fromBytes: 0,
      toBytes: prefijo.bytes,
      fromSeq: 0,
      toSeq: prefijo.lastSeq,
      prefixSha256: prefijo.sha256,
    });
    expect(meta.index).toBe(2);
    expect(readFileSync(path.join(cold, "0001.jsonl"), "utf8")).toBe("NO TOCAR\n");
    await writer.close();
  });

  it("ultimoCheckpoint devuelve el de índice más alto, o null si no hay ninguno", async () => {
    const root = tempRoot();
    const cold = path.join(root, "cold");
    expect(await ultimoCheckpoint(cold)).toBeNull();
    const dir = path.join(root, NAME);
    const writer = await CaptureWriter.open({ dir, sessionId: "gw-test", name: NAME, logger: makeLogger() });
    writer.record("chats.delete", [JID]);
    const prefijo = await writer.prefijo();
    const origen = path.join(dir, CAPTURE_FILE_NAME);
    const primero = await escribirCheckpoint({ source: origen, coldDir: cold, fromBytes: 0, toBytes: prefijo.bytes, fromSeq: 0, toSeq: 1, prefixSha256: prefijo.sha256 });
    writer.record("chats.delete", [JID]);
    const prefijo2 = await writer.prefijo();
    const segundo = await escribirCheckpoint({ source: origen, coldDir: cold, fromBytes: primero.toBytes, toBytes: prefijo2.bytes, fromSeq: 1, toSeq: 2, prefixSha256: prefijo2.sha256 });
    const ultimo = await ultimoCheckpoint(cold);
    expect(ultimo?.index).toBe(2);
    expect(ultimo?.segmentSha256).toBe(segundo.segmentSha256);
    await writer.close();
  });
});
