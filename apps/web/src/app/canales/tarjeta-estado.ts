import { type EstadoDelCanal } from "./estado-canal";

/*
 * Vista de la tarjeta de WhatsApp (lógica pura, sin React). Traduce el estado técnico del canal
 * (`estadoDelCanal`) y los equipos pendientes de aprobación a una de seis vistas que ve la persona.
 * La tarjeta muestra una vista a la vez: una acción principal, y lo secundario va en el menú "⋯".
 */

export type VistaTarjeta = "sin_conectar" | "aprobacion" | "escanear" | "conectado" | "atencion";

/** Forma del código completo que se escribe para aprobar: ABCD-EFGH. Solo orienta a la persona; el servidor decide. */
export const FORMA_CODIGO = /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/;

/** Equipo que espera aprobación (contrato de listarDispositivosPendientesAction). Sin secretos. */
export interface DispositivoPendiente {
  code: string;
  solicitadoAt: string;
  expiraAt: string;
}

/**
 * Elige la vista. Orden:
 * 1. Conectado: manda la lectura del latido (estadoDelCanal), aunque haya equipos pendientes.
 * 2. Bloqueo sospechado o error: necesita atención.
 * 3. Equipos pendientes de aprobación: esperando aprobación (con su código).
 * 4. QR vigente: escanear el código con el teléfono.
 * 5. Gateway vivo sin QR (estadoDelCanal: reconectando, motivo esperando_qr): esperando aprobación.
 * 6. Resto: sin conectar.
 */
export function vistaDeTarjeta(decision: EstadoDelCanal, pendientes: ReadonlyArray<DispositivoPendiente>): VistaTarjeta {
  if (decision.estado === "conectado") return "conectado";
  if (decision.estado === "error") return "atencion";
  if (pendientes.length > 0) return "aprobacion";
  if (decision.estado === "escanear_qr") return "escanear";
  if (decision.estado === "reconectando") return "aprobacion";
  return "sin_conectar";
}

/** Sí si la vista ofrece "Volver a conectar" (reinicia el gateway y pide un código nuevo). */
export function vistaPermiteVolverAConectar(vista: VistaTarjeta): boolean {
  return vista === "aprobacion" || vista === "atencion";
}

/** Sí si la vista muestra la fila de sincronización y el historial (solo con el canal conectado). */
export function vistaMuestraSincronizacion(vista: VistaTarjeta): boolean {
  return vista === "conectado";
}

/**
 * Tiempo transcurrido en texto para "Sincronizado hace X". Entradas: minutos y el texto de cada unidad
 * (strings.canales.baileys.sync.age). Sin tiempo previo, null.
 */
export function tiempoDesde(minutos: number | null, textos: { now: string; minutes: string; hours: string; days: string }): string | null {
  if (minutos === null) return null;
  if (minutos < 1) return textos.now;
  if (minutos < 60) return textos.minutes.replace("{n}", String(minutos));
  const horas = Math.floor(minutos / 60);
  if (horas < 48) return textos.hours.replace("{n}", String(horas));
  return textos.days.replace("{n}", String(Math.floor(horas / 24)));
}

/** Tipo de entrada de la actividad de WhatsApp, para el texto que ve la persona (strings.canales.baileys.tarjeta.actividad). */
export type TipoActividad = "qr" | "conectado" | "aviso" | "otro";

/**
 * Traduce un evento de salud del gateway a un tipo legible. Los latidos no son actividad para la persona: se
 * descartan (devuelve null).
 */
export function tipoActividad(kind: string): TipoActividad | null {
  if (kind === "gateway.heartbeat" || kind === "gateway.heartbeat_state") return null;
  if (kind === "gateway.qr") return "qr";
  if (kind === "gateway.connected" || kind === "gateway.paired") return "conectado";
  if (kind === "gateway.suspected_block" || kind === "gateway.auth_failed") return "aviso";
  return "otro";
}
