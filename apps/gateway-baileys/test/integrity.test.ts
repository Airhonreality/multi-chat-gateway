import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkHistoryIntegrity } from "../src/history/integrity";
import { HistoryService } from "../src/history/service";
import { HistoryStore } from "../src/history/store";
import { TEST_CONFIG, ORG, CHANNEL, fakeCore, fakeNet, fakeUploader, silentLogger } from "./helpers";

describe("checkHistoryIntegrity", () => {
  let dir: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "mcg-integrity-"));
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("una base sana pasa y no se modifica", () => {
    const file = path.join(dir, "history.sqlite");
    const store = new HistoryStore(file);
    store.enqueue("message", "chat|A1|msg", { n: 1 }, 1000);
    store.close();
    const antes = fs.readFileSync(file);

    const outcome = checkHistoryIntegrity(file);

    expect(outcome).toEqual({ ok: true, result: "ok" });
    expect(fs.readFileSync(file).equals(antes)).toBe(true);
  });

  it("un fichero con basura falla, no se borra ni se altera", () => {
    const file = path.join(dir, "history.sqlite");
    const basura = Buffer.from("esto no es una base sqlite ".repeat(200));
    fs.writeFileSync(file, basura);

    const outcome = checkHistoryIntegrity(file);

    expect(outcome.ok).toBe(false);
    expect(outcome.result.length).toBeGreaterThan(0);
    expect(fs.existsSync(file)).toBe(true);
    expect(fs.readFileSync(file).equals(basura)).toBe(true);
  });

  it("un fichero inexistente falla sin crearlo", () => {
    const file = path.join(dir, "no-existe.sqlite");

    expect(checkHistoryIntegrity(file)).toEqual({ ok: false, result: "fichero no encontrado" });
    expect(fs.existsSync(file)).toBe(false);
  });

  it("el servicio no importa nada si la base falla la comprobación, y no la toca", () => {
    const file = path.join(dir, "history.sqlite");
    const basura = Buffer.from("basura ".repeat(300));
    fs.writeFileSync(file, basura);
    const store = new HistoryStore(":memory:");
    store.enqueue("message", "pendiente", {}, 0);
    const service = new HistoryService({
      store,
      core: fakeCore(),
      net: fakeNet(),
      uploader: fakeUploader(),
      config: { ...TEST_CONFIG, enabled: true },
      organizationId: ORG,
      channelId: CHANNEL,
      logger: silentLogger(),
      historyFile: file,
      progressIntervalMs: 1_000_000,
    });

    service.start();

    expect(store.queueCounts().pending).toBe(1);
    expect(store.queueCounts().running).toBe(0);
    expect(fs.readFileSync(file).equals(basura)).toBe(true);
    service.stop();
    store.close();
  });
});
