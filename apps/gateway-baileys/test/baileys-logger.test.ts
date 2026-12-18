import type { SocketConfig } from "@whiskeysockets/baileys";
import { describe, expect, it, vi } from "vitest";
import { MOTIVO_RESTART_TRAS_VINCULAR, loggerParaBaileys } from "../src/baileys-logger";

/*
 * Baileys registra el stream:error con `logger.error({ reasonNode, fullErrorNode }, "stream errored out")`. El 515
 * (restartRequired) llega justo después de vincular: es el paso normal, no un error. Cualquier otro código sigue en
 * nivel 50.
 */
function registroFalso() {
  const base = {
    level: "info",
    trace: vi.fn(),
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    child: vi.fn(),
  };
  base.child.mockImplementation(() => base);
  return base;
}

const streamError = (code: string) => ({
  reasonNode: undefined,
  fullErrorNode: { tag: "stream:error", attrs: { code } },
});

type ILogger = SocketConfig["logger"];
const comoLogger = (base: ReturnType<typeof registroFalso>) => base as unknown as ILogger;

describe("loggerParaBaileys: stream:error 515 tras vincular", () => {
  it("un stream:error 515 no produce nivel 50: se registra como warn con su motivo", () => {
    const base = registroFalso();
    loggerParaBaileys(comoLogger(base)).error(streamError("515"), "stream errored out");

    expect(base.error).not.toHaveBeenCalled();
    expect(base.warn).toHaveBeenCalledWith(
      expect.objectContaining({ motivo: MOTIVO_RESTART_TRAS_VINCULAR, codigo: "515" }),
      "stream errored out",
    );
  });

  it("un stream:error con otro código sigue siendo nivel 50", () => {
    for (const code of ["401", "503"]) {
      const base = registroFalso();
      const nodo = streamError(code);
      loggerParaBaileys(comoLogger(base)).error(nodo, "stream errored out");

      expect(base.error).toHaveBeenCalledWith(nodo, "stream errored out");
      expect(base.warn).not.toHaveBeenCalled();
    }
  });

  it("otros errores de Baileys siguen en nivel 50 tal cual", () => {
    const base = registroFalso();
    const obj = { error: "fallo" };
    loggerParaBaileys(comoLogger(base)).error(obj, "Failed to create own LID session");

    expect(base.error).toHaveBeenCalledWith(obj, "Failed to create own LID session");
    expect(base.warn).not.toHaveBeenCalled();
  });

  it("los hijos (child) conservan la reclasificación y info/warn se pasan tal cual", () => {
    const base = registroFalso();
    const logger = loggerParaBaileys(comoLogger(base));
    logger.child({ class: "baileys" }).error(streamError("515"), "stream errored out");
    expect(base.error).not.toHaveBeenCalled();
    expect(base.warn).toHaveBeenCalledWith(expect.objectContaining({ codigo: "515" }), "stream errored out");

    logger.info({ a: 1 }, "x");
    expect(base.info).toHaveBeenCalledWith({ a: 1 }, "x");
  });
});
