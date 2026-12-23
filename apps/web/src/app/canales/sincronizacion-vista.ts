import type { HistoryProgress } from "@agency/contracts";
import { historyPercent } from "@/lib/history/progress";
import { strings } from "@/lib/strings";

/*
 * Línea de sincronización de la tarjeta de WhatsApp (lógica pura, sin React ni base). Lo que ve la persona sale
 * del estado ACTUAL de la importación del historial; el último resultado guardado de la sincronización solo
 * aporta la hora de la comprobación. Así un fallo antiguo (p. ej. de antes de vincular) no se presenta como el
 * estado de un canal que ya está importando o conectado. Un error con texto de fallo solo sale de la respuesta
 * de la última petición (SyncRowControl), con su motivo; esta línea nunca dice «No se pudo sincronizar».
 */

/** Lo que muestra la línea de sincronización de la tarjeta conectada. Serializable (se pasa del servidor al cliente). */
export type LineaSincronizacion =
  | { tipo: "importando"; porcentaje: number }
  | { tipo: "pausada" }
  | { tipo: "con_errores"; fallidos: number }
  | { tipo: "sincronizado"; tiempo: string }
  | { tipo: "comprobacion_anterior"; tiempo: string }
  | { tipo: "nunca" };

/** Campos del progreso de importación que necesita la línea. */
export type ImportacionLinea = Pick<HistoryProgress, "state" | "chatsTotal" | "chatsComplete" | "queueDead">;

/** Último registro guardado de sincronización: si fue correcto y el tiempo transcurrido ya en texto. */
export interface RegistroLinea {
  ok: boolean;
  tiempo: string;
}

/**
 * Elige la línea. Orden:
 * 1. Importación en curso o pendiente: progreso. Pausada: aviso de reanudar. Con errores: los fallidos.
 * 2. Sin importación activa (completa, parcial o sin historial): el último registro de sincronización.
 *    Registro correcto: «Sincronizado hace X». Registro fallido: «Última comprobación hace X», sin afirmar
 *    fallo, porque el canal está conectado ahora. Sin registro: «Todavía no sincronizado».
 */
export function lineaDeSincronizacion(importacion: ImportacionLinea | null, registro: RegistroLinea | null): LineaSincronizacion {
  if (importacion !== null) {
    if (importacion.state === "importing" || importacion.state === "pending") {
      return { tipo: "importando", porcentaje: historyPercent(importacion) };
    }
    if (importacion.state === "paused") return { tipo: "pausada" };
    if (importacion.state === "failed") return { tipo: "con_errores", fallidos: importacion.queueDead };
  }
  if (registro === null) return { tipo: "nunca" };
  return registro.ok ? { tipo: "sincronizado", tiempo: registro.tiempo } : { tipo: "comprobacion_anterior", tiempo: registro.tiempo };
}

/** Texto de la línea (cadenas en strings.ts). */
export function textoLineaSincronizacion(linea: LineaSincronizacion): string {
  const S = strings.canales.sync;
  switch (linea.tipo) {
    case "importando":
      return S.importando.replace("{porcentaje}", String(linea.porcentaje));
    case "pausada":
      return S.importacionPausada;
    case "con_errores":
      return linea.fallidos > 0 ? S.conErrores.replace("{n}", String(linea.fallidos)) : S.conErroresSinDetalle;
    case "sincronizado":
      return S.sincronizado.replace("{tiempo}", linea.tiempo);
    case "comprobacion_anterior":
      return S.comprobacionAnterior.replace("{tiempo}", linea.tiempo);
    case "nunca":
      return S.nunca;
  }
}
