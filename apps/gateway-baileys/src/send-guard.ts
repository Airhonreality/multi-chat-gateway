/**
 * Control de envíos en vivo del gateway (A5 de la ronda de estabilidad):
 * - pacing: retardo aleatorio de 1,5 a 4 s antes de cada envío real (doc 03 §4.3);
 * - breaker: un 429 o un 403 de WhatsApp pausa los envíos del gateway durante un tiempo;
 * - tope diario: no más de N envíos por día local (contador en memoria, se reinicia con el proceso).
 *
 * Mientras hay pausa o tope, los comandos no se envían: se acusan `not_sent` con código `RATE_LIMITED`,
 * y el relay del núcleo los reintenta con backoff. Nunca se reenvían por su cuenta.
 *
 * El reloj, el azar y la espera se inyectan para que las pruebas sean deterministas.
 */

import { CODIGO_LIMITE_ENVIO } from "@agency/channel-baileys-client";

export const PACING_MIN_MS = 1_500;
export const PACING_MAX_MS = 4_000;
export const PAUSA_WHATSAPP_MS = 30 * 60_000;
export const TOPE_DIARIO_POR_DEFECTO = 300;

/** Código del acuse cuando el gateway no envía por pausa o tope (compartido con el canal). */
export const CODIGO_LIMITE = CODIGO_LIMITE_ENVIO;

export interface SendGuardOptions {
  pausaMs?: number;
  topeDiario?: number;
  pacingMinMs?: number;
  pacingMaxMs?: number;
  ahora?: () => number;
  azar?: () => number;
}

export class SendGuard {
  private pausadoHasta = 0;
  private dia = "";
  private enviosHoy = 0;
  private readonly pausaMs: number;
  private readonly topeDiario: number;
  private readonly pacingMin: number;
  private readonly pacingMax: number;
  private readonly ahora: () => number;
  private readonly azar: () => number;

  constructor(options: SendGuardOptions = {}) {
    this.pausaMs = options.pausaMs ?? PAUSA_WHATSAPP_MS;
    this.topeDiario = options.topeDiario ?? TOPE_DIARIO_POR_DEFECTO;
    this.pacingMin = options.pacingMinMs ?? PACING_MIN_MS;
    this.pacingMax = options.pacingMaxMs ?? PACING_MAX_MS;
    this.ahora = options.ahora ?? (() => Date.now());
    this.azar = options.azar ?? Math.random;
  }

  /** Retardo antes del próximo envío, entre el mínimo y el máximo del pacing. */
  retardoAntesDeEnviar(): number {
    return Math.round(this.pacingMin + this.azar() * (this.pacingMax - this.pacingMin));
  }

  /** True mientras WhatsApp tiene pausados los envíos de este gateway. */
  estaPausado(): boolean {
    return this.ahora() < this.pausadoHasta;
  }

  /** Pausa tras un 429 o un 403 de WhatsApp. Otros códigos no pausan. */
  registrarRespuestaWhatsApp(statusCode: number | undefined): boolean {
    if (statusCode !== 429 && statusCode !== 403) return false;
    this.pausadoHasta = Math.max(this.pausadoHasta, this.ahora() + this.pausaMs);
    return true;
  }

  /** True si ya se alcanzó el tope de envíos del día local. */
  topeAlcanzado(): boolean {
    this.comprobarDia();
    return this.enviosHoy >= this.topeDiario;
  }

  /** Cuenta un envío real que WhatsApp aceptó o que se intentó (cuenta también los `unknown`). */
  registrarEnvio(): void {
    this.comprobarDia();
    this.enviosHoy += 1;
  }

  /** Envíos contados hoy (día local). */
  enviosDeHoy(): number {
    this.comprobarDia();
    return this.enviosHoy;
  }

  get topeDiarioConfigurado(): number {
    return this.topeDiario;
  }

  /** Motivo del límite actual, o null si se puede enviar. */
  motivoLimite(): string | null {
    if (this.estaPausado()) return "WhatsApp pausó los envíos de este gateway (429/403)";
    if (this.topeAlcanzado()) return `tope diario de ${this.topeDiario} envíos alcanzado`;
    return null;
  }

  private comprobarDia(): void {
    const d = new Date(this.ahora());
    const clave = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (clave !== this.dia) {
      this.dia = clave;
      this.enviosHoy = 0;
    }
  }
}

export type ResultadoEnvio =
  | { status: "not_sent"; code: "INVALID_RECIPIENT" | typeof CODIGO_LIMITE; message: string }
  | { status: "unknown"; code: "SEND_ERROR" };

/**
 * Clasifica un error del socket sin mirar el texto en general. Usa el código HTTP de Baileys
 * (`output.statusCode`): 429 y 403 son límites de WhatsApp (no se envió). El texto solo decide
 * el caso explícito "not registered" (número sin WhatsApp).
 */
export function clasificarErrorDeEnvio(error: unknown): ResultadoEnvio {
  const statusCode = codigoHttpDeError(error);
  if (statusCode === 429) return { status: "not_sent", code: CODIGO_LIMITE, message: "WhatsApp respondió 429" };
  if (statusCode === 403) return { status: "not_sent", code: "INVALID_RECIPIENT", message: "WhatsApp respondió 403" };
  const texto = (error instanceof Error ? error.message : String(error)).toLowerCase();
  if (texto.includes("not registered")) return { status: "not_sent", code: "INVALID_RECIPIENT", message: "destinatario no válido" };
  return { status: "unknown", code: "SEND_ERROR" };
}

/** Código HTTP que Baileys adjunta al error de envío (Boom `output.statusCode`), o undefined. */
export function codigoHttpDeError(error: unknown): number | undefined {
  const withOutput = error as { output?: { statusCode?: unknown } } | null;
  const code = withOutput?.output?.statusCode;
  return typeof code === "number" ? code : undefined;
}

/** Tope diario desde el entorno (`GATEWAY_DAILY_SEND_CAP`). Valor no válido: el por defecto. */
export function topeDiarioDesdeEntorno(env: Record<string, string | undefined> = process.env): number {
  const n = Number.parseInt(env.GATEWAY_DAILY_SEND_CAP ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : TOPE_DIARIO_POR_DEFECTO;
}
