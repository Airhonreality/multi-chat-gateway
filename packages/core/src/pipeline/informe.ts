/**
 * Etapa (h) del pipeline: informe automático de una pasada (C1, C7, C10; diseño §3.8, D59, D60, D83, I-N2).
 *
 * El informe no guarda nada. Cada llamada lee los tres orígenes (base, cola del gateway y diario) y cuenta con COUNT
 * en el momento de la lectura (D60): así un cambio en la base se refleja sin reiniciar nada. Los orígenes los
 * calculan los adaptadores (packages/db, apps/gateway-baileys y apps/web); aquí solo se combinan.
 */
import { type DiarioLeido, type EntradaDiario } from "./intervenciones";

export interface VentanaPasada {
  /** Inicio de la pasada (ISO-8601). Las acciones anteriores son de arranque y no cuentan. */
  inicio: string;
  /** Fin de la pasada (ISO-8601). Las acciones posteriores no cuentan. */
  fin: string;
}

/** Contadores de la base (COUNT al leer). Los calcula packages/db. */
export interface ContadoresBase {
  /** Números con más de una conversación o más de un contacto: contacto y conversación del mismo número (C7, D83). */
  paresDuplicados: number;
  /** Conversaciones @lid sin número resoluble: límite de la medida de pares, se cuentan aparte. */
  lidSinNumero: number;
  /** Contactos sin nombre real y sin número: se muestran como "(sin nombre)" (I-N2). */
  sinNombreSinNumero: number;
  /** Estados (chat_jid status@broadcast) guardados como conversación: conversaciones y sus mensajes (C7). Esperado: 0. */
  statusBroadcast: { conversaciones: number; mensajes: number };
}

/** Contadores de la cola del gateway (COUNT al leer). Los calcula apps/gateway-baileys. */
export interface ContadoresCola {
  /** Elementos de la cola en estado dead: error grave (D59 a). */
  colaDead: number;
  colaDeadPorTipo: { message: number; media: number; backfill_chat: number };
  /** Medios con causa final que no son de infraestructura: fallo del teléfono. */
  fallosTelefono: number;
  /** Medios con causa final y detalle infra_agotada: fallo de nuestra infraestructura (D59 b). */
  fallosInfraestructura: number;
}

export interface Intervenciones {
  total: number;
  manuales: number;
  reinicios: number;
  scriptsAjenos: number;
}

/** Cuenta las entradas del diario cuyo momento cae dentro de la ventana, extremos incluidos (C10). */
export function contarIntervenciones(entradas: readonly EntradaDiario[], ventana: VentanaPasada): Intervenciones {
  const inicio = Date.parse(ventana.inicio);
  const fin = Date.parse(ventana.fin);
  const cuenta: Intervenciones = { total: 0, manuales: 0, reinicios: 0, scriptsAjenos: 0 };
  for (const entrada of entradas) {
    const momento = Date.parse(entrada.momento);
    if (momento < inicio || momento > fin) continue;
    cuenta.total += 1;
    if (entrada.tipo === "manual") cuenta.manuales += 1;
    else if (entrada.tipo === "reinicio") cuenta.reinicios += 1;
    else cuenta.scriptsAjenos += 1;
  }
  return cuenta;
}

/** Informe de una pasada. Las claves siguen el diseño §3.8 (snake_case, para el fichero JSON de la pasada). */
export interface Informe {
  version: 1;
  generado: string;
  ventana: VentanaPasada;
  /** C10: la pasada es válida solo si no hubo intervenciones en la ventana y todo el diario se leyó. */
  intervenciones: {
    total: number;
    manuales: number;
    reinicios: number;
    scripts_ajenos: number;
    lineas_no_validas: number;
    valida: boolean;
  };
  /** Errores graves (C7, D59 a): hoy, los elementos dead de la cola. */
  errores_graves: {
    total: number;
    cola_dead: { total: number; por_tipo: { message: number; media: number; backfill_chat: number } };
  };
  /** Fallos por origen (D59 b): la infraestructura no se mezcla con los fallos del teléfono. */
  fallos: { telefono: number; infraestructura: number };
  /**
   * C7 con D83. Esperado: 0 en pares_duplicados y en status_broadcast. lid_sin_numero es el límite de la medida de
   * pares y se cuenta aparte.
   */
  c7: {
    pares_duplicados: number;
    lid_sin_numero: number;
    status_broadcast: { conversaciones: number; mensajes: number };
  };
  /** I-N2: contactos sin nombre real y sin número, mostrados como "(sin nombre)". */
  nombres: { sin_nombre_sin_numero: number };
}

export interface ConstruirInformeInput {
  base: ContadoresBase;
  cola: ContadoresCola;
  diario: DiarioLeido;
  ventana: VentanaPasada;
  generado: Date;
}

/** Combina los orígenes ya leídos en el informe. Función pura. */
export function construirInforme(input: ConstruirInformeInput): Informe {
  const cuenta = contarIntervenciones(input.diario.entradas, input.ventana);
  return {
    version: 1,
    generado: input.generado.toISOString(),
    ventana: { inicio: input.ventana.inicio, fin: input.ventana.fin },
    intervenciones: {
      total: cuenta.total,
      manuales: cuenta.manuales,
      reinicios: cuenta.reinicios,
      scripts_ajenos: cuenta.scriptsAjenos,
      lineas_no_validas: input.diario.lineasNoValidas,
      valida: cuenta.total === 0 && input.diario.lineasNoValidas === 0,
    },
    errores_graves: {
      total: input.cola.colaDead,
      cola_dead: { total: input.cola.colaDead, por_tipo: { ...input.cola.colaDeadPorTipo } },
    },
    fallos: { telefono: input.cola.fallosTelefono, infraestructura: input.cola.fallosInfraestructura },
    c7: {
      pares_duplicados: input.base.paresDuplicados,
      lid_sin_numero: input.base.lidSinNumero,
      status_broadcast: {
        conversaciones: input.base.statusBroadcast.conversaciones,
        mensajes: input.base.statusBroadcast.mensajes,
      },
    },
    nombres: { sin_nombre_sin_numero: input.base.sinNombreSinNumero },
  };
}

/** Puertos de lectura del informe. Cada método cuenta en el momento de la llamada; no hay caché. */
export interface LectorInforme {
  base(): Promise<ContadoresBase>;
  cola(): Promise<ContadoresCola>;
  diario(): Promise<DiarioLeido>;
}

/** Produce el informe de la pasada leyendo los orígenes en esta llamada (D60). */
export async function producirInforme(lector: LectorInforme, ventana: VentanaPasada, generado: Date): Promise<Informe> {
  const base = await lector.base();
  const cola = await lector.cola();
  const diario = await lector.diario();
  return construirInforme({ base, cola, diario, ventana, generado });
}
