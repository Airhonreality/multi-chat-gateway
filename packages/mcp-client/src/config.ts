import { z } from "zod";
import { McpClientError } from "./errores";

/**
 * Configuración de un servidor MCP. Las cabeceras y el entorno llegan ya resueltos desde
 * secretos (nivel 1); este paquete nunca contiene valores reales.
 */

/** Nombre de cabecera HTTP válido (token RFC 7230). */
const NOMBRE_CABECERA = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
/** Ruta de comando sin ningún metacarácter de shell: solo letras, dígitos, punto, guion, guion bajo y barra. */
const COMANDO_SEGURO = /^[A-Za-z0-9._\-/]+$/;
/** Nombre de variable de entorno POSIX. */
const NOMBRE_ENTORNO = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Hosts que pueden usar http sin TLS (solo bucle local). */
const HOSTS_LOCALES = new Set(["localhost", "127.0.0.1", "[::1]"]);

const NombreServidor = z.string().regex(/^[a-z0-9_-]{1,64}$/, "nombre de servidor no válido");

const CabecerasSchema = z
  .record(
    z.string().regex(NOMBRE_CABECERA, "nombre de cabecera no válido"),
    z
      .string()
      .min(1, "valor de cabecera vacío")
      .max(4096)
      .refine((v) => !/[\r\n\0]/.test(v), "valor de cabecera con saltos de línea"),
  )
  .default({});

/** URL https, o http solo hacia bucle local. Sin credenciales embebidas en la URL. */
const UrlServidorSchema = z
  .string()
  .max(2048)
  .refine((valor) => {
    let url: URL;
    try {
      url = new URL(valor);
    } catch {
      return false;
    }
    if (url.username !== "" || url.password !== "") return false;
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && HOSTS_LOCALES.has(url.hostname);
  }, "la URL debe ser https, o http hacia localhost");

const ConfigHttpSchema = z.object({
  transporte: z.literal("http"),
  nombre: NombreServidor.default("mcp"),
  url: UrlServidorSchema,
  cabeceras: CabecerasSchema,
});

const ConfigStdioSchema = z.object({
  transporte: z.literal("stdio"),
  nombre: NombreServidor.default("mcp"),
  comando: z.string().min(1).max(256),
  argumentos: z.array(z.string().max(4096)).max(64).default([]),
  entorno: z
    .record(
      z.string().regex(NOMBRE_ENTORNO, "nombre de variable no válido"),
      z.string().max(4096),
    )
    .default({}),
});

const ConfigServidorSchema = z.discriminatedUnion("transporte", [ConfigHttpSchema, ConfigStdioSchema]);

export type ConfigServidorMcp = z.infer<typeof ConfigServidorSchema>;
export type ConfigHttpMcp = z.infer<typeof ConfigHttpSchema>;
export type ConfigStdioMcp = z.infer<typeof ConfigStdioSchema>;

/**
 * Valida la configuración. Los mensajes de error solo citan rutas de campo y motivo, nunca valores,
 * porque las cabeceras y el entorno pueden contener secretos.
 */
export function parseConfigServidorMcp(entrada: unknown): ConfigServidorMcp {
  // Comprobación previa y explícita: un comando con metacaracteres tiene código propio.
  if (
    typeof entrada === "object" &&
    entrada !== null &&
    (entrada as { transporte?: unknown }).transporte === "stdio" &&
    typeof (entrada as { comando?: unknown }).comando === "string" &&
    !COMANDO_SEGURO.test((entrada as { comando: string }).comando)
  ) {
    throw new McpClientError(
      "COMANDO_CON_METACARACTERES",
      "El comando stdio contiene caracteres no permitidos; use solo una ruta o nombre simple, sin shell",
    );
  }
  const resultado = ConfigServidorSchema.safeParse(entrada);
  if (!resultado.success) {
    const campos = [...new Set(resultado.error.issues.map((i) => i.path.join(".") || "(raíz)"))];
    throw new McpClientError(
      "CONFIG_INVALIDA",
      `Configuración de servidor MCP inválida en: ${campos.join(", ")}`,
    );
  }
  return resultado.data;
}
