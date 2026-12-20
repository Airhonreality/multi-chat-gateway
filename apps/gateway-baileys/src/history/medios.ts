/**
 * Máquina de estados de los medios del historial (F3, unidad 1, D1; diseño docs/diseno-pipeline.md §2.3).
 *
 * Un solo camino: si el medio es descargable, se descarga; si no es posible, se pide el reenvío al teléfono, sin importar
 * la antigüedad. Los estados finales son `disponible` (con objeto) y `no_disponible` (con una causa de D1). El motivo fino
 * va en `detalle`, que no es un estado (DP4). Este módulo no toca red ni base: los tipos, la fase inicial, la lectura
 * de la fase guardada y la cuota de reenvíos son funciones puras.
 */

export type EstadoMedio =
  | "pendiente"
  | "descargando"
  | "reintento_red"
  | "en_espera_infra"
  | "pidiendo_reenvio"
  | "disponible"
  | "no_disponible";

/** Causas finales de D1 (exactamente estas cuatro; DP4). */
export type CausaMedio = "telefono_no_responde" | "telefono_sin_medio" | "error_descarga_persistente" | "sin_clave";

/** Motivo fino de un medio. No es un estado. */
export type DetalleMedio =
  | "sin_url_en_historial"
  | "fuera_de_retencion"
  | "expirado_tras_reenvio"
  | "sin_mediakey_en_historial"
  | "demasiado_grande"
  | "infra_agotada"
  | "cola_reenvio_agotada";

const ESTADOS: ReadonlySet<string> = new Set<EstadoMedio>([
  "pendiente",
  "descargando",
  "reintento_red",
  "en_espera_infra",
  "pidiendo_reenvio",
  "disponible",
  "no_disponible",
]);

export interface FaseMedio {
  estado: EstadoMedio;
  /** Inicio del estado actual, en ms. Mide los topes de en_espera_infra y pidiendo_reenvio (I-F1). */
  desde: number;
  /** true desde la primera petición de reenvío. Un no_disponible siempre lo tiene (I-F2). */
  reenvioIntentado: boolean;
  detalle: DetalleMedio | null;
  /** Causa final. Solo en no_disponible. */
  causa: CausaMedio | null;
  /** true si la subida trajo el objeto; false si el almacén ya lo tenía. Solo en disponible. */
  subida: boolean;
  /** Veces que el socket volvió sin descarga para este medio (tope de D1: infraReconnectLimit). */
  reconexiones: number;
}

export function faseInicial(desde: number): FaseMedio {
  return { estado: "pendiente", desde, reenvioIntentado: false, detalle: null, causa: null, subida: false, reconexiones: 0 };
}

/** Pasa el medio a pidiendo_reenvio. Entrar aquí ya cuenta como reenvío pedido (I-F2). */
export function pasarAPidiendo(fase: FaseMedio, detalle: DetalleMedio | null, desde: number): FaseMedio {
  return { ...fase, estado: "pidiendo_reenvio", desde, reenvioIntentado: true, detalle };
}

/** Lee la fase guardada en la cola. Null si no hay fase o el texto no es una fase válida. */
export function parseFase(texto: string | null): FaseMedio | null {
  if (texto === null) return null;
  let leido: unknown;
  try {
    leido = JSON.parse(texto);
  } catch {
    return null;
  }
  if (typeof leido !== "object" || leido === null) return null;
  const crudo = leido as Partial<Record<keyof FaseMedio, unknown>>;
  if (typeof crudo.estado !== "string" || !ESTADOS.has(crudo.estado)) return null;
  return {
    estado: crudo.estado as EstadoMedio,
    desde: typeof crudo.desde === "number" ? crudo.desde : 0,
    reenvioIntentado: crudo.reenvioIntentado === true,
    detalle: (crudo.detalle as DetalleMedio | null | undefined) ?? null,
    causa: (crudo.causa as CausaMedio | null | undefined) ?? null,
    subida: crudo.subida === true,
    reconexiones: typeof crudo.reconexiones === "number" ? crudo.reconexiones : 0,
  };
}

/**
 * Cuota de reenvíos: como mucho `limite` envíos en cualquier ventana de `ventanaMs` (DP11, 10 por minuto por defecto).
 * Vive en memoria: tras reiniciar el proceso la ventana empieza de cero.
 */
export class CuotaReenvios {
  private readonly envios: number[] = [];
  private readonly limite: number;
  private readonly ventanaMs: number;

  constructor(limite: number, ventanaMs = 60_000) {
    this.limite = limite;
    this.ventanaMs = ventanaMs;
  }

  /** Reserva un envío en `ahora` si queda cuota en la ventana. Devuelve false si no queda. */
  tomar(ahora: number): boolean {
    this.purgar(ahora);
    if (this.envios.length >= this.limite) return false;
    this.envios.push(ahora);
    return true;
  }

  /** Instante (ms) en que sale el envío más antiguo de la ventana y vuelve a haber cuota. */
  proximoHueco(ahora: number): number {
    this.purgar(ahora);
    const primero = this.envios[0];
    return primero === undefined ? ahora : primero + this.ventanaMs;
  }

  private purgar(ahora: number): void {
    while (this.envios.length > 0 && this.envios[0]! <= ahora - this.ventanaMs) this.envios.shift();
  }
}
