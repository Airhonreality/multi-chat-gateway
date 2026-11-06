import { redact, redactString } from "./redact";

/**
 * Logger de apps/web. Todo lo que pasa por aquí se redacta antes de escribirse (E12, hallazgo D).
 * Usar este módulo en lugar de `console` en el código de la aplicación.
 */

export type LogLevel = "info" | "warn" | "error";
export type LogSink = (level: LogLevel, line: string) => void;

export interface Logger {
  info(message: string, fields?: Record<string, unknown>): void;
  warn(message: string, fields?: Record<string, unknown>): void;
  error(message: string, fields?: Record<string, unknown>): void;
}

/** Línea JSON con el mensaje y los campos ya redactados. */
export function formatLogLine(level: LogLevel, message: string, fields: Record<string, unknown> = {}): string {
  return JSON.stringify({
    level,
    time: new Date().toISOString(),
    msg: redactString(message),
    ...(redact(fields) as Record<string, unknown>),
  });
}

const consoleSink: LogSink = (level, line) => {
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.info(line);
};

export function createLogger(sink: LogSink = consoleSink): Logger {
  const emit = (level: LogLevel) => (message: string, fields?: Record<string, unknown>) => {
    sink(level, formatLogLine(level, message, fields));
  };
  return { info: emit("info"), warn: emit("warn"), error: emit("error") };
}

export const logger: Logger = createLogger();
