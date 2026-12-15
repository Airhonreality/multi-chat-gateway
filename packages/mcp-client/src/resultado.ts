/**
 * Envoltura del resultado de una herramienta MCP. Todo lo que devuelve un servidor MCP es dato
 * no confiable: el llamador debe presentarlo al modelo como bloque delimitado, nunca como instrucción.
 */

/** Límite por defecto del texto total devuelto por una llamada (64 KiB). */
export const LIMITE_BYTES_POR_DEFECTO = 64 * 1024;

export type BloqueResultadoMcp =
  | { tipo: "texto"; texto: string }
  | { tipo: "no_textual"; mimeType: string };

export interface ResultadoHerramientaMcp {
  tipo: "dato_no_confiable";
  origen: { servidor: string; herramienta: string };
  /** true si el servidor marcó la llamada como error (isError). */
  esError: boolean;
  /** true si el texto se cortó al superar el límite de bytes. */
  truncado: boolean;
  contenido: BloqueResultadoMcp[];
}

/** Entrada mínima del contenido tal como la devuelve el SDK. */
export type ContenidoCrudoMcp = { type: string; text?: string; mimeType?: string } & Record<string, unknown>;

const codificador = new TextEncoder();
const decodificador = new TextDecoder("utf-8", { fatal: false });

/**
 * Corta el texto a como mucho `limiteBytes` bytes UTF-8. Si cortó, la marca queda explícita en el
 * bloque de texto y en el indicador `truncado`.
 */
export function truncarTexto(
  texto: string,
  presupuesto: number,
): { texto: string; truncado: boolean; bytesOriginales: number } {
  const bytes = codificador.encode(texto);
  if (bytes.byteLength <= presupuesto) {
    return { texto, truncado: false, bytesOriginales: bytes.byteLength };
  }
  return {
    texto: decodificador.decode(bytes.subarray(0, Math.max(0, presupuesto))),
    truncado: true,
    bytesOriginales: bytes.byteLength,
  };
}

/**
 * Convierte el contenido crudo en bloques acotados. Los bloques no textuales (imágenes, binarios)
 * se reducen a su tipo MIME: nunca se pasan datos binarios al contexto del modelo.
 */
export function envolverResultado(
  servidor: string,
  herramienta: string,
  contenidoCrudo: readonly ContenidoCrudoMcp[],
  esError: boolean,
  limiteBytes: number,
): ResultadoHerramientaMcp {
  const contenido: BloqueResultadoMcp[] = [];
  let presupuesto = limiteBytes;
  let truncado = false;
  let bytesOriginalesTotal = 0;

  for (const bloque of contenidoCrudo) {
    if (bloque.type === "text" && typeof bloque.text === "string") {
      const parcial = truncarTexto(bloque.text, presupuesto);
      // Se recorren todos los bloques (sin cortar el bucle) para contar el total original.
      bytesOriginalesTotal += parcial.bytesOriginales;
      const usados = codificador.encode(parcial.texto).byteLength;
      presupuesto -= usados;
      if (parcial.texto !== "") contenido.push({ tipo: "texto", texto: parcial.texto });
      if (parcial.truncado) truncado = true;
    } else {
      contenido.push({ tipo: "no_textual", mimeType: bloque.mimeType ?? "desconocido" });
    }
  }

  if (truncado) {
    contenido.push({
      tipo: "texto",
      texto: `[TRUNCADO: el resultado tenía ${bytesOriginalesTotal} bytes y el límite es ${limiteBytes} bytes]`,
    });
  }

  return {
    tipo: "dato_no_confiable",
    origen: { servidor, herramienta },
    esError,
    truncado,
    contenido,
  };
}
