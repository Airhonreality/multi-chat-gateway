import { EventEmitter } from "node:events";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaileysEvent } from "@whiskeysockets/baileys";
import {
  CAPTURE_FILE_NAME,
  CLOSE_REQUEST_FILE,
  CLOSE_RESULT_FILE,
  MANIFEST_FILE_NAME,
  assertCaptureLocation,
  decodeRecordLine,
  isLinked,
  readCaptureManifest,
  resolveCaptureRoot,
  resolveColdRoot,
  sha256File,
} from "../src/raw-capture";
import { RawCaptureSession } from "../src/raw-capture-session";

const WORK = path.join(homedir(), ".cache", "mcg-work");
const JID = "34600111222@s.whatsapp.net";
const SIN_VINCULO = {};
const VINCULADO = { me: { id: `${JID.split("@")[0]}:1@s.whatsapp.net` } };
/** Fecha local fija: el nombre de la carpeta es 2026-12-18-primera-conexion. */
const AHORA = () => new Date(2026, 11, 18, 12, 0, 0);
const NOMBRE = "2026-12-18-primera-conexion";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Todos los nombres del mapa de eventos de Baileys (si cambia la librería, el typecheck avisa). */
const EVENTOS_BAILEYS: Record<BaileysEvent, true> = {
  // Añadidos en Baileys 7.2+ (aviso de typecheck tras subir la librería).
  "agent.update": true,
  "chat-assignment.update": true,
  "connection.update": true,
  "creds.update": true,
  "messaging-history.set": true,
  "messaging-history.status": true,
  "chats.upsert": true,
  "chats.update": true,
  "lid-mapping.update": true,
  "chats.delete": true,
  "presence.update": true,
  "contacts.upsert": true,
  "contacts.update": true,
  "messages.delete": true,
  "messages.update": true,
  "messages.media-update": true,
  "messages.upsert": true,
  "messages.reaction": true,
  "message-receipt.update": true,
  "groups.upsert": true,
  "groups.update": true,
  "group-participants.update": true,
  "group.join-request": true,
  "group.member-tag.update": true,
  "blocklist.set": true,
  "blocklist.update": true,
  call: true,
  "labels.edit": true,
  "labels.association": true,
  "newsletter.reaction": true,
  "newsletter.view": true,
  "newsletter-participants.update": true,
  "newsletter-settings.update": true,
  "message-capping.update": true,
  "chats.lock": true,
  "settings.update": true,
};

const roots: string[] = [];
beforeEach(() => {
  mkdirSync(WORK, { recursive: true });
});
afterEach(() => {
  for (const root of roots.splice(0)) rmTree(root);
});

function rmTree(target: string): void {
  if (!existsSync(target)) return;
  if (lstatSync(target).isDirectory()) {
    chmodSync(target, 0o755);
    for (const name of readdirSync(target)) rmTree(path.join(target, name));
  }
  rmSync(target, { recursive: true, force: true });
}

function makeRoot(): string {
  const root = mkdtempSync(path.join(WORK, "raw-session-"));
  roots.push(root);
  return root;
}

function makeLogger() {
  return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
}

const esperar = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sondeo de peticiones cada 20 ms; checkpoints fuera del alcance salvo que la prueba los pida. */
function sesion(root: string, logger = makeLogger(), extra: Partial<ConstructorParameters<typeof RawCaptureSession>[0]> = {}) {
  return new RawCaptureSession({
    sessionId: "gw-test",
    env: { MCG_CAPTURE_DIR: path.join(root, "captures"), MCG_CAPTURE_COLD_DIR: path.join(root, "cold") },
    logger,
    now: AHORA,
    pollMs: 20,
    checkpointMs: 600_000,
    checkpointEvery: 1_000_000,
    ...extra,
  });
}

function lineas(dir: string) {
  return readFileSync(path.join(dir, CAPTURE_FILE_NAME), "utf8")
    .split("\n")
    .filter((l) => l.length > 0)
    .map((l) => decodeRecordLine(l));
}

describe("criterio de vínculo y rutas", () => {
  it("vinculada = creds.me presente (criterio de Baileys) o registered = true", () => {
    expect(isLinked(SIN_VINCULO)).toBe(false);
    expect(isLinked({ registered: false })).toBe(false);
    expect(isLinked({ me: undefined })).toBe(false);
    expect(isLinked(VINCULADO)).toBe(true);
    expect(isLinked({ registered: true })).toBe(true);
  });

  it("por defecto la captura va fuera del repo y de /tmp; la copia fría, en ~/.cache/mcg-backups/captures", () => {
    const home = "/home/prueba";
    expect(resolveCaptureRoot({}, home)).toBe(path.join(home, ".local", "share", "multi_chat_gateway", "captures"));
    expect(resolveColdRoot({}, home)).toBe(path.join(home, ".cache", "mcg-backups", "captures"));
    expect(resolveCaptureRoot({ MCG_CAPTURE_DIR: "/srv/caps" }, home)).toBe("/srv/caps");
    expect(resolveColdRoot({ MCG_CAPTURE_COLD_DIR: "/srv/cold" }, home)).toBe("/srv/cold");
    expect(resolveCaptureRoot({}, home).startsWith("/tmp")).toBe(false);
  });
});

describe("ubicación de la captura frente al repo", () => {
  function repoTemporal(ignorar: string | null) {
    const repo = path.join(makeRoot(), "repo");
    mkdirSync(repo, { recursive: true });
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    if (ignorar !== null) writeFileSync(path.join(repo, ".gitignore"), `${ignorar}\n`);
    return repo;
  }

  it("fuera del repo no exige nada", () => {
    const repo = repoTemporal(null);
    expect(() => assertCaptureLocation(path.join(makeRoot(), "captures", NOMBRE), repo)).not.toThrow();
  });

  it("dentro del repo y sin .gitignore que lo cubra, se rechaza", () => {
    const repo = repoTemporal(null);
    expect(() => assertCaptureLocation(path.join(repo, "captures", NOMBRE), repo)).toThrow(/gitignore/i);
  });

  it("dentro del repo con .gitignore que lo cubre, se permite", () => {
    const repo = repoTemporal("captures/");
    expect(() => assertCaptureLocation(path.join(repo, "captures", NOMBRE), repo)).not.toThrow();
  });
});

describe("RawCaptureSession: activación y ciclo de vida", () => {
  it("sin vínculo abre la captura del día y graba los eventos del socket, también los anteriores a abrirla", async () => {
    const root = makeRoot();
    const logger = makeLogger();
    const session = sesion(root, logger);
    const socket = new EventEmitter();

    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { connection: "connecting" });
    socket.emit("creds.update", { registrationId: 1 });
    await session.close();

    const dir = path.join(root, "captures", NOMBRE);
    expect(await readCaptureManifest(dir)).toMatchObject({ status: "in_progress", totalRecords: 2, sessionId: "gw-test" });
    expect(lineas(dir).map((r) => r.event)).toEqual(["connection.update", "creds.update"]);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it("con sesión ya vinculada y sin captura en curso no crea nada", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socket = new EventEmitter();
    session.onSocket(socket, VINCULADO);
    socket.emit("chats.upsert", [{ id: JID }]);
    await vi.waitFor(() => expect(session.state).toBe("idle"));
    await session.close();
    expect(existsSync(path.join(root, "captures"))).toBe(false);
  });

  it("(a) con silencio prolongado tras el vínculo NO se completa: sigue en curso y sin copia final", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "x" });
    socket.emit("creds.update", VINCULADO);
    socket.emit("messaging-history.set", { chats: [{ id: JID }], messages: [], isLatest: true });
    await esperar(1500);

    const dir = path.join(root, "captures", NOMBRE);
    expect(session.state).toBe("capturing");
    expect(lineas(dir)).toHaveLength(3);
    expect(await readCaptureManifest(dir)).toMatchObject({ status: "in_progress" });
    expect(existsSync(path.join(root, "cold", NOMBRE))).toBe(false);
    await session.close();
  });

  it("(c) cierre explícito: copia final verificada, marcada completa y con el operador", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "x" });
    socket.emit("creds.update", VINCULADO);
    socket.emit("messaging-history.set", { chats: [{ id: JID }], messages: [], isLatest: true });

    const cierre = await session.capturaClose("operador-prueba");
    expect(cierre).toMatchObject({ estado: "sellada" });
    const dir = path.join(root, "captures", NOMBRE);
    const manifest = await readCaptureManifest(dir);
    expect(manifest).toMatchObject({ status: "complete", totalRecords: 3, closedBy: "operador-prueba" });

    const destino = path.join(root, "cold", NOMBRE);
    expect(await sha256File(path.join(destino, CAPTURE_FILE_NAME))).toBe(manifest?.sha256);
    expect(statSync(path.join(destino, CAPTURE_FILE_NAME)).mode & 0o777).toBe(0o444);
    await session.finished;
    expect(session.state).toBe("done");
    expect((await session.capturaClose("otro")).estado).toBe("ya_sellada");
  });

  it("(c2) una petición en disco (como gateway-control.sh capture-close) se atiende y deja su resultado", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "x" });
    socket.emit("creds.update", VINCULADO);

    const raiz = path.join(root, "captures");
    mkdirSync(raiz, { recursive: true });
    writeFileSync(path.join(raiz, CLOSE_REQUEST_FILE), JSON.stringify({ id: "peticion-1", operador: "operador-disco" }));
    await vi.waitFor(() => expect(existsSync(path.join(raiz, CLOSE_RESULT_FILE))).toBe(true), { timeout: 3000 });

    const resultado = JSON.parse(readFileSync(path.join(raiz, CLOSE_RESULT_FILE), "utf8")) as Record<string, unknown>;
    expect(resultado).toMatchObject({ id: "peticion-1", estado: "sellada", operador: "operador-disco" });
    expect(existsSync(path.join(raiz, CLOSE_REQUEST_FILE))).toBe(false);
    expect(await readCaptureManifest(path.join(raiz, NOMBRE))).toMatchObject({ status: "complete", closedBy: "operador-disco" });
    await session.close();
  });

  it("una petición de cierre sin captura en curso responde sin_captura", async () => {
    const root = makeRoot();
    const session = sesion(root);
    session.onSocket(new EventEmitter(), VINCULADO);
    const raiz = path.join(root, "captures");
    mkdirSync(raiz, { recursive: true });
    writeFileSync(path.join(raiz, CLOSE_REQUEST_FILE), JSON.stringify({ id: "sin-1", operador: "op" }));
    await vi.waitFor(() => expect(existsSync(path.join(raiz, CLOSE_RESULT_FILE))).toBe(true), { timeout: 3000 });
    expect(JSON.parse(readFileSync(path.join(raiz, CLOSE_RESULT_FILE), "utf8"))).toMatchObject({ id: "sin-1", estado: "sin_captura" });
    await session.close();
  });

  it("(b) checkpoint por número de eventos: segmento 0001 con el contenido y el sha256 del prefijo", async () => {
    const root = makeRoot();
    const session = sesion(root, makeLogger(), { checkpointEvery: 3 });
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "1" });
    socket.emit("creds.update", { registrationId: 1 });
    socket.emit("chats.upsert", [{ id: JID }]);

    const cold = path.join(root, "cold", `${NOMBRE}.checkpoints`);
    await vi.waitFor(() => expect(existsSync(path.join(cold, "0001.json"))).toBe(true), { timeout: 3000 });
    const local = readFileSync(path.join(root, "captures", NOMBRE, CAPTURE_FILE_NAME));
    const meta = JSON.parse(readFileSync(path.join(cold, "0001.json"), "utf8")) as {
      fromBytes: number;
      toBytes: number;
      toSeq: number;
      segmentSha256: string;
      prefixSha256: string;
    };
    const segmento = readFileSync(path.join(cold, "0001.jsonl"));
    expect(meta).toMatchObject({ fromBytes: 0, toSeq: 3 });
    expect(segmento.equals(local.subarray(0, meta.toBytes))).toBe(true);
    expect(meta.segmentSha256).toBe(sha(segmento));
    expect(meta.prefixSha256).toBe(sha(local.subarray(0, meta.toBytes)));
    expect(statSync(path.join(cold, "0001.jsonl")).mode & 0o777).toBe(0o444);
    await session.close();
  });

  it("(b2) checkpoints incrementales por tiempo: cada segmento empieza donde acabó el anterior", async () => {
    const root = makeRoot();
    const session = sesion(root, makeLogger(), { checkpointMs: 100, checkpointEvery: 1_000_000 });
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "1" });
    socket.emit("creds.update", { registrationId: 1 });

    const cold = path.join(root, "cold", `${NOMBRE}.checkpoints`);
    await vi.waitFor(() => expect(existsSync(path.join(cold, "0001.json"))).toBe(true), { timeout: 3000 });
    socket.emit("chats.upsert", [{ id: JID }]);
    await vi.waitFor(() => expect(existsSync(path.join(cold, "0002.json"))).toBe(true), { timeout: 3000 });

    const meta1 = JSON.parse(readFileSync(path.join(cold, "0001.json"), "utf8")) as { toBytes: number; toSeq: number };
    const meta2 = JSON.parse(readFileSync(path.join(cold, "0002.json"), "utf8")) as { fromBytes: number; fromSeq: number; toBytes: number };
    expect(meta2.fromBytes).toBe(meta1.toBytes);
    expect(meta2.fromSeq).toBe(meta1.toSeq);
    const unidos = Buffer.concat([readFileSync(path.join(cold, "0001.jsonl")), readFileSync(path.join(cold, "0002.jsonl"))]);
    const local = readFileSync(path.join(root, "captures", NOMBRE, CAPTURE_FILE_NAME));
    expect(unidos.equals(local.subarray(0, meta2.toBytes))).toBe(true);
    await session.close();
  });

  it("reinicio durante el primer vínculo: reanuda la misma carpeta, no crea otra", async () => {
    const root = makeRoot();
    const primera = sesion(root);
    const socket1 = new EventEmitter();
    primera.onSocket(socket1, SIN_VINCULO);
    socket1.emit("connection.update", { qr: "1" });
    socket1.emit("connection.update", { qr: "2" });
    await primera.close();

    const segunda = sesion(root);
    const socket2 = new EventEmitter();
    segunda.onSocket(socket2, SIN_VINCULO);
    socket2.emit("connection.update", { qr: "3" });
    await segunda.close();

    expect(readdirSync(path.join(root, "captures"))).toEqual([NOMBRE]);
    const dir = path.join(root, "captures", NOMBRE);
    expect(lineas(dir).map((r) => r.seq)).toEqual([1, 2, 3]);
    expect(await readCaptureManifest(dir)).toMatchObject({ status: "in_progress", totalRecords: 3 });
  });

  it("reinicio tras vincularse: retoma la captura en curso y se completa con el cierre explícito", async () => {
    const root = makeRoot();
    const primera = sesion(root);
    const socket1 = new EventEmitter();
    primera.onSocket(socket1, SIN_VINCULO);
    socket1.emit("connection.update", { qr: "1" });
    await primera.close();

    const segunda = sesion(root);
    const socket2 = new EventEmitter();
    segunda.onSocket(socket2, VINCULADO);
    socket2.emit("messaging-history.set", { chats: [], messages: [], isLatest: false });
    const cierre = await segunda.capturaClose("prueba-reinicio");

    const dir = path.join(root, "captures", NOMBRE);
    expect(cierre).toMatchObject({ estado: "sellada" });
    expect(readdirSync(path.join(root, "captures"))).toEqual([NOMBRE]);
    expect(lineas(dir).map((r) => r.seq)).toEqual([1, 2]);
    expect(await readCaptureManifest(dir)).toMatchObject({ status: "complete", totalRecords: 2, closedBy: "prueba-reinicio" });
    expect(existsSync(path.join(root, "cold", NOMBRE, MANIFEST_FILE_NAME))).toBe(true);
    await segunda.close();
  });

  it("una reconexión (socket nuevo) sigue escribiendo en la misma captura", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socketA = new EventEmitter();
    session.onSocket(socketA, SIN_VINCULO);
    socketA.emit("connection.update", { qr: "1" });
    const socketB = new EventEmitter();
    session.onSocket(socketB, SIN_VINCULO);
    socketB.emit("connection.update", { qr: "2" });
    await session.close();

    const dir = path.join(root, "captures", NOMBRE);
    expect(readdirSync(path.join(root, "captures"))).toEqual([NOMBRE]);
    expect(lineas(dir).map((r) => r.seq)).toEqual([1, 2]);
  });

  it("si ya existe una captura completa de ese día, usa un nombre nuevo y no toca la anterior", async () => {
    const root = makeRoot();
    const primera = sesion(root);
    const socket1 = new EventEmitter();
    primera.onSocket(socket1, SIN_VINCULO);
    socket1.emit("creds.update", VINCULADO);
    await primera.capturaClose("prueba");
    const manifestPrimera = await readCaptureManifest(path.join(root, "captures", NOMBRE));

    const segunda = sesion(root);
    const socket2 = new EventEmitter();
    segunda.onSocket(socket2, SIN_VINCULO);
    socket2.emit("connection.update", { qr: "nueva" });
    await segunda.close();

    expect(readdirSync(path.join(root, "captures")).sort()).toEqual([NOMBRE, `${NOMBRE}-2`].sort());
    expect(await readCaptureManifest(path.join(root, "captures", NOMBRE))).toEqual(manifestPrimera);
  });

  it("un fallo de la captura no tumba el gateway: onSocket y close no lanzan y se registra", async () => {
    const root = makeRoot();
    const bloqueo = path.join(root, "no-es-carpeta");
    writeFileSync(bloqueo, "x");
    const logger = makeLogger();
    const session = sesion(root, logger, { env: { MCG_CAPTURE_DIR: bloqueo, MCG_CAPTURE_COLD_DIR: path.join(root, "cold") } });
    const socket = new EventEmitter();

    expect(() => session.onSocket(socket, SIN_VINCULO)).not.toThrow();
    expect(() => socket.emit("connection.update", { qr: "1" })).not.toThrow();
    await expect(session.close()).resolves.toBeUndefined();
    expect(logger.error).toHaveBeenCalled();
  });

  it("captura dentro del repo sin .gitignore: no arranca y lo registra", async () => {
    const root = makeRoot();
    const repo = path.join(root, "repo");
    mkdirSync(repo, { recursive: true });
    expect(spawnSync("git", ["init", "-q", repo]).status).toBe(0);
    const logger = makeLogger();
    const session = sesion(root, logger, {
      env: { MCG_CAPTURE_DIR: path.join(repo, "captures"), MCG_CAPTURE_COLD_DIR: path.join(root, "cold") },
      repoRoot: repo,
    });
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    socket.emit("connection.update", { qr: "1" });
    await session.close();
    expect(existsSync(path.join(repo, "captures"))).toBe(false);
    expect(logger.error).toHaveBeenCalled();
  });
});

describe("cobertura de eventos", () => {
  it("graba todos los eventos de BaileysEventMap más un nombre desconocido (suscripción genérica)", async () => {
    const root = makeRoot();
    const session = sesion(root);
    const socket = new EventEmitter();
    session.onSocket(socket, SIN_VINCULO);
    const nombres = Object.keys(EVENTOS_BAILEYS);
    for (const nombre of nombres) socket.emit(nombre, { nombre });
    socket.emit("evento.nuevo.de.baileys", { futuro: true });
    await session.close();

    const dir = path.join(root, "captures", NOMBRE);
    expect(lineas(dir).map((r) => r.event)).toEqual([...nombres, "evento.nuevo.de.baileys"]);
    // Sin número fijo: el mapa EVENTOS_BAILEYS tiene que cubrir todos los nombres que tipa Baileys (typecheck).
    expect(nombres.length).toBeGreaterThanOrEqual(36);
  });
});
