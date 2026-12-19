import { strings } from "@/lib/strings";
import { GATEWAY_FRESH_MS } from "./sync-policy";

/*
 * Estado del canal de WhatsApp (Baileys): fuente única (D17). Lógica pura, sin base ni procesos: Canales,
 * /sources y la cabecera de la bandeja muestran el mismo estado a partir de las mismas entradas (las lee
 * estado-canal-lectura.ts). Cada estado trae su acción: el botón que el operador debe pulsar a continuación.
 */

export type EstadoCanal = "conectado" | "escanear_qr" | "reconectando" | "sin_gateway" | "error";
export type AccionCanal = "ninguna" | "actualizar_qr" | "conectar" | "volver_a_arrancar";
export type PasoAsistente = "connect" | "scan" | "done";
export type MotivoEstado =
  | "en_linea"
  | "qr_listo"
  | "esperando_qr"
  | "sin_canal"
  | "sesion_guardada"
  | "sin_sesion"
  | "sin_conexion_gateway"
  | "bloqueo_sospechado";

export interface EntradasEstadoCanal {
  /** Hay un canal Baileys en la organización. */
  hayCanal: boolean;
  /** `gateways.status` del gateway del canal, o null si no hay fila. */
  estadoGateway: string | null;
  /** Momento (ms) del último latido, o null si nunca llegó. */
  latidoMs: number | null;
  ahoraMs: number;
  /** Hay un proceso del gateway en marcha (lanzado por esta app o de una ejecución anterior). */
  gatewayVivo: boolean;
  /** Hay un QR que se puede escanear ahora (la lectura aplica la caducidad y el arranque). */
  qrVigente: boolean;
  /** Hay configuración guardada: el gateway puede volver a conectar sin pedir QR. */
  sesionRestaurable: boolean;
  /** Último evento de salud que no sea QR (`gateway.<tipo>`), o null. */
  ultimoEvento: string | null;
  /** Resultado del sondeo en vivo al gateway (GET /api/gateway/qr). Undefined: no se sondeó. */
  gatewayAlcanzable?: boolean;
  /** El canal ya tuvo gateway: hubo latido o QR persistido en la base. */
  gatewayConocido?: boolean;
}

export interface EstadoDelCanal {
  estado: EstadoCanal;
  accion: AccionCanal;
  paso: PasoAsistente;
  motivo: MotivoEstado;
}

/** Evento que indica posible bloqueo de la cuenta: reiniciar no lo arregla, hay que revisar el teléfono. */
export const EVENTO_BLOQUEO = "gateway.suspected_block";

/**
 * Deriva el estado del canal. Orden de las reglas:
 * 1. Sin canal: sin gateway (Conectar crea el canal y arranca el gateway).
 * 2. Latido reciente y gateway "online": conectado. Un "online" sin latido reciente no cuenta.
 * 3. Bloqueo sospechado (sin conexión): error, con revisión en el teléfono.
 * 4. Gateway vivo (proceso o latido reciente): escanear QR si hay QR vigente; si no, reconectando.
 * 5. Gateway no vivo y ya conocido, sin respuesta del gateway: sin conexión con el gateway.
 * 6. Gateway no vivo: sin gateway. Con sesión guardada, Conectar la reutiliza sin QR.
 */
export function estadoDelCanal(entradas: EntradasEstadoCanal): EstadoDelCanal {
  if (!entradas.hayCanal) return { estado: "sin_gateway", accion: "conectar", paso: "connect", motivo: "sin_canal" };

  const latidoReciente = entradas.latidoMs !== null && entradas.ahoraMs - entradas.latidoMs <= GATEWAY_FRESH_MS;
  if (latidoReciente && entradas.estadoGateway === "online") {
    return { estado: "conectado", accion: "ninguna", paso: "done", motivo: "en_linea" };
  }
  if (entradas.ultimoEvento === EVENTO_BLOQUEO) {
    return { estado: "error", accion: "volver_a_arrancar", paso: "scan", motivo: "bloqueo_sospechado" };
  }
  if (entradas.gatewayVivo || latidoReciente) {
    return entradas.qrVigente
      ? { estado: "escanear_qr", accion: "actualizar_qr", paso: "scan", motivo: "qr_listo" }
      : { estado: "reconectando", accion: "volver_a_arrancar", paso: "scan", motivo: "esperando_qr" };
  }
  if (entradas.gatewayAlcanzable === false && entradas.gatewayConocido === true) {
    return { estado: "sin_gateway", accion: "conectar", paso: "connect", motivo: "sin_conexion_gateway" };
  }
  return {
    estado: "sin_gateway",
    accion: "conectar",
    paso: "connect",
    motivo: entradas.sesionRestaurable ? "sesion_guardada" : "sin_sesion",
  };
}

/** Etiqueta corta del estado (cabeceras, insignias, tablas). */
export function etiquetaDelEstado(estado: EstadoCanal): string {
  return strings.canales.baileys.estado.label[estado];
}

/** Texto que explica el estado y dice qué hacer. Sin launcher, cambia la forma de volver a arrancar. */
export function textoDelEstado(decision: EstadoDelCanal, conLanzador: boolean): string {
  const sin = strings.canales.baileys.estado.textoSinLanzador;
  if (!conLanzador) {
    if (decision.motivo === "esperando_qr") return sin.esperandoQr;
    if (decision.motivo === "bloqueo_sospechado") return sin.bloqueo;
    if (decision.motivo === "sin_conexion_gateway") return sin.sinConexionGateway;
    if (decision.estado === "sin_gateway") return sin.sinGateway;
  }
  return strings.canales.baileys.estado.texto[decision.motivo];
}
