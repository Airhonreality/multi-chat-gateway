/*
 * Catálogo de `pnpm agentes`: grupos, acciones, opciones y ejemplos. Una sola fuente para el análisis
 * de argumentos y para la ayuda (`--ayuda`), así no pueden divergir.
 */
import { OPCIONES_GLOBALES, type AccionDef, type GrupoDef, type OpcionDef } from "./cli";

const OPCION_ARCHIVO: OpcionDef = { nombre: "archivo", tipo: "valor", descripcion: "Ruta a un archivo JSON." };
const OPCION_EJECUTAR: OpcionDef = {
  nombre: "ejecutar",
  tipo: "bandera",
  descripcion: "Aplica los cambios. Sin esta bandera solo se muestra el plan y no se escribe nada.",
};

export const GRUPOS: GrupoDef[] = [
  {
    nombre: "proveedores",
    descripcion: "Conexiones con proveedores de IA (OpenRouter, DeepSeek, OpenAI, compatibles). Las claves viven en secretos.",
    acciones: [
      {
        nombre: "listar",
        posicionales: [],
        opciones: [],
        descripcion: "Lista las conexiones guardadas, con su secreto (solo el nombre) y la conexión activa.",
        ejemplos: ["pnpm agentes proveedores listar", "pnpm agentes proveedores listar --json"],
      },
      {
        nombre: "probar",
        posicionales: ["id"],
        opciones: [{ nombre: "modelo", tipo: "valor", descripcion: "Modelo para la llamada de prueba. Por defecto, el primero de la lista." }],
        descripcion: "Comprueba la clave guardada con una llamada mínima al proveedor. No cambia nada.",
        ejemplos: ["pnpm agentes proveedores probar openrouter", "pnpm agentes proveedores probar openrouter --modelo mi-modelo"],
      },
      {
        nombre: "modelos",
        posicionales: ["id"],
        opciones: [
          { nombre: "buscar", tipo: "valor", descripcion: "Filtra por texto en el id o el nombre del modelo (sin distinguir mayúsculas)." },
          { nombre: "con-herramientas", tipo: "bandera", descripcion: "Solo modelos que declaran soporte de herramientas." },
        ],
        descripcion: "Lista los modelos que ofrece el proveedor de una conexión.",
        ejemplos: [
          "pnpm agentes proveedores modelos openrouter",
          "pnpm agentes proveedores modelos openrouter --buscar claude --con-herramientas",
        ],
      },
      {
        nombre: "agregar",
        posicionales: [],
        opciones: [
          { nombre: "preset", tipo: "valor", descripcion: "Proveedor: openrouter, deepseek, openai o personalizado." },
          { nombre: "id", tipo: "valor", descripcion: "Identificador simple: minúsculas, números, - y _ (máximo 40)." },
          { nombre: "nombre", tipo: "valor", descripcion: "Nombre visible (máximo 60 caracteres)." },
          { nombre: "base-url", tipo: "valor", descripcion: "URL base. Solo con --preset personalizado (https, o http en localhost)." },
          { nombre: "secreto", tipo: "valor", descripcion: "Secreto con la clave. Por defecto ai.<id>.api_key. Debe existir ya." },
          { nombre: "reemplazar", tipo: "bandera", descripcion: "Sustituye la conexión si ya existe ese id." },
        ],
        descripcion: "Añade una conexión con un proveedor. No recibe la clave: si el secreto no existe, indica el comando para guardarla.",
        ejemplos: [
          "pnpm agentes proveedores agregar --preset openrouter --id openrouter --nombre OpenRouter",
          "pnpm agentes proveedores agregar --preset personalizado --id local --nombre Local --base-url http://localhost:11434/v1 --secreto ai.local.api_key",
        ],
      },
      {
        nombre: "editar",
        posicionales: ["id"],
        opciones: [
          { nombre: "nombre", tipo: "valor", descripcion: "Nuevo nombre visible." },
          { nombre: "base-url", tipo: "valor", descripcion: "Nueva URL base. Solo conexiones personalizadas." },
          { nombre: "activa", tipo: "valor", descripcion: "true: pasa a ser la conexión activa del motor (vacía los modelos). false: la desactiva." },
        ],
        descripcion: "Cambia solo lo indicado de una conexión. No toca la clave.",
        ejemplos: ["pnpm agentes proveedores editar openrouter --nombre 'OpenRouter principal' --activa true"],
      },
      {
        nombre: "quitar",
        posicionales: ["id"],
        opciones: [{ nombre: "confirmar", tipo: "bandera", descripcion: "Obligatoria. Sin ella no se quita nada." }],
        descripcion: "Quita la conexión de los ajustes. Nunca borra el secreto de su clave.",
        ejemplos: ["pnpm agentes proveedores quitar local --confirmar"],
      },
    ],
  },
  {
    nombre: "agentes",
    descripcion: "Definiciones de agentes. Cada publicación crea una versión inmutable si el contenido cambia.",
    acciones: [
      {
        nombre: "listar",
        posicionales: [],
        opciones: [],
        descripcion: "Lista los agentes con su versión publicada.",
        ejemplos: ["pnpm agentes agentes listar"],
      },
      {
        nombre: "ver",
        posicionales: ["slug"],
        opciones: [],
        descripcion: "Muestra la definición publicada de un agente.",
        ejemplos: ["pnpm agentes agentes ver clasificador"],
      },
      {
        nombre: "publicar",
        posicionales: [],
        opciones: [OPCION_ARCHIVO],
        descripcion: "Crea el agente, o publica una versión nueva si ya existe. Sin cambios no crea versión.",
        ejemplos: ["pnpm agentes agentes publicar --archivo mi-agente.json"],
      },
    ],
  },
  {
    nombre: "flujos",
    descripcion: "Flujos: grafos acíclicos de agentes con aristas condicionadas por campos de salida.",
    acciones: [
      {
        nombre: "listar",
        posicionales: [],
        opciones: [],
        descripcion: "Lista los flujos con su versión publicada.",
        ejemplos: ["pnpm agentes flujos listar"],
      },
      {
        nombre: "ver",
        posicionales: ["slug"],
        opciones: [],
        descripcion: "Muestra la definición publicada de un flujo.",
        ejemplos: ["pnpm agentes flujos ver atencion_general"],
      },
      {
        nombre: "publicar",
        posicionales: [],
        opciones: [OPCION_ARCHIVO],
        descripcion: "Valida el flujo (ciclos, agentes publicados, herramientas activas) y publica una versión.",
        ejemplos: ["pnpm agentes flujos publicar --archivo mi-flujo.json"],
      },
      {
        nombre: "activo",
        posicionales: [],
        opciones: [],
        descripcion: "Muestra el flujo activo de la organización (o que responde el pipeline E9).",
        ejemplos: ["pnpm agentes flujos activo"],
      },
      {
        nombre: "activar",
        posicionales: ["slug"],
        opciones: [],
        descripcion: "Marca un flujo publicado como activo. Los mensajes entrantes se responden con él como borrador.",
        ejemplos: ["pnpm agentes flujos activar atencion_general"],
      },
      {
        nombre: "desactivar",
        posicionales: [],
        opciones: [],
        descripcion: "Quita el flujo activo: vuelve el pipeline E9.",
        ejemplos: ["pnpm agentes flujos desactivar"],
      },
      {
        nombre: "probar",
        posicionales: ["slug"],
        opciones: [
          { nombre: "mensaje", tipo: "valor", descripcion: "Mensaje de cliente de ejemplo (obligatorio)." },
          { nombre: "modelo", tipo: "valor", descripcion: "Modelo del proveedor. Por defecto, el más barato que admite herramientas." },
          { nombre: "conexion", tipo: "valor", descripcion: "Id de la conexión de proveedor. Por defecto, la del primer agente del flujo." },
        ],
        descripcion:
          "Ejecuta el flujo publicado contra un mensaje de ejemplo y muestra la traza (nodos, herramientas, arista, validador, coste). Llama al proveedor real con su clave guardada; no escribe conversaciones ni envía.",
        ejemplos: [
          'pnpm agentes flujos probar atencion_general --mensaje "¿Tienen mesas de roble?"',
          'pnpm agentes flujos probar atencion_general --mensaje "Hola" --json',
        ],
      },
    ],
  },
  {
    nombre: "herramientas",
    descripcion: "Fuentes de herramientas (MCP y base de datos) y habilitación de sus herramientas. Solo las de solo lectura se habilitan.",
    acciones: [
      {
        nombre: "fuentes-listar",
        posicionales: [],
        opciones: [],
        descripcion: "Lista las fuentes registradas con el número de herramientas y de habilitadas.",
        ejemplos: ["pnpm agentes herramientas fuentes-listar"],
      },
      {
        nombre: "fuente-mcp-registrar",
        posicionales: [],
        opciones: [OPCION_ARCHIVO],
        descripcion:
          "Registra o actualiza una fuente MCP. Sin valores literales: las cabeceras y variables se declaran como [{\"cabecera\": \"NOMBRE\", \"desdeEntorno\": \"VARIABLE\"}] (o [{\"variable\": ..., \"desdeEntorno\": ...}] en stdio) y el valor se lee del entorno al conectar.",
        ejemplos: ["pnpm agentes herramientas fuente-mcp-registrar --archivo mi-fuente.json"],
      },
      {
        nombre: "fuente-bd-registrar",
        posicionales: [],
        opciones: [OPCION_ARCHIVO],
        descripcion:
          "Registra o actualiza una fuente de base de datos de solo lectura. El archivo lleva solo el nombre del secreto con la conexión (kind base_datos, secreto), la lista blanca de tablas, columnas y filtros, y los límites; nunca la cadena de conexión. Antes de guardar consulta la base: si el usuario puede escribir, es superusuario o no coincide la lista blanca, no guarda nada.",
        ejemplos: ["pnpm agentes herramientas fuente-bd-registrar --archivo mi-bd.json"],
      },
      {
        nombre: "descubrir",
        posicionales: ["fuente"],
        opciones: [],
        descripcion:
          "Sustituye las herramientas de la fuente: consulta el servidor MCP, o genera una herramienta por tabla de la lista blanca (base de datos). Si falla, no se guarda nada.",
        ejemplos: ["pnpm agentes herramientas descubrir docs_internas", "pnpm agentes herramientas descubrir bd_crm"],
      },
      {
        nombre: "habilitar",
        posicionales: ["toolId"],
        opciones: [],
        descripcion: "Habilita una herramienta de una fuente (mcp.<fuente>.<nombre> o base_datos.<tabla>.buscar). Solo de solo lectura.",
        ejemplos: ["pnpm agentes herramientas habilitar mcp.docs_internas.buscar", "pnpm agentes herramientas habilitar base_datos.pedidos.buscar"],
      },
      {
        nombre: "deshabilitar",
        posicionales: ["toolId"],
        opciones: [],
        descripcion: "Deshabilita una herramienta de una fuente.",
        ejemplos: ["pnpm agentes herramientas deshabilitar mcp.docs_internas.buscar"],
      },
    ],
  },
  {
    nombre: "aplicar",
    descripcion: "Aplica un documento con proveedores, fuentes, agentes y flujos. Por defecto muestra el plan (dry-run).",
    accionImplicita: true,
    acciones: [
      {
        nombre: "aplicar",
        posicionales: ["documento"],
        opciones: [OPCION_EJECUTAR],
        descripcion:
          "Compara el documento con el estado actual y muestra el plan. Con --ejecutar aplica solo si el plan no tiene errores, todo o nada: si un elemento falla, se revierte el documento entero (código 4). Aplicar dos veces no crea versiones nuevas.",
        ejemplos: [
          "pnpm agentes aplicar mi-configuracion.json",
          "pnpm agentes aplicar mi-configuracion.json --ejecutar --json",
        ],
      },
    ],
  },
];

export const NOMBRES_GRUPOS = GRUPOS.map((g) => g.nombre);

const CABECERA = "Uso: pnpm agentes <grupo> <acción> [argumentos] [opciones]";

function lineaOpcion(o: OpcionDef): string {
  const flag = o.tipo === "valor" ? `--${o.nombre} <valor>` : `--${o.nombre}`;
  return `  ${flag.padEnd(26)} ${o.descripcion}`;
}

/** Ayuda general: todos los grupos y las opciones globales. */
export function ayudaGeneral(): string {
  const grupos = GRUPOS.map((g) => `  ${g.nombre.padEnd(14)} ${g.descripcion}`);
  return [
    CABECERA,
    "",
    "Configura agentes, flujos, herramientas y proveedores desde la terminal. Las claves nunca se pasan",
    "como argumento: se guardan con `pnpm secrets:set`.",
    "",
    "Grupos:",
    ...grupos,
    "",
    "Opciones globales:",
    ...OPCIONES_GLOBALES.map(lineaOpcion),
    "",
    "Códigos de salida: 0 éxito, 2 uso incorrecto, 3 validación o plan con errores,",
    "4 error de infraestructura, 5 no encontrado.",
    "",
    "Ayuda de un grupo: pnpm agentes <grupo> --ayuda",
    "Ayuda de una acción: pnpm agentes <grupo> <acción> --ayuda",
  ].join("\n");
}

/** Ayuda de un grupo: sus acciones con ejemplos. */
export function ayudaGrupo(grupo: GrupoDef): string {
  const lineas = [`pnpm agentes ${grupo.nombre}: ${grupo.descripcion}`, ""];
  if (grupo.accionImplicita) {
    const accion = grupo.acciones[0] as AccionDef;
    return [...lineas, ayudaAccion(grupo, accion)].join("\n");
  }
  lineas.push("Acciones:");
  for (const a of grupo.acciones) lineas.push(`  ${a.nombre.padEnd(20)} ${a.descripcion}`);
  lineas.push("", "Ejemplos:");
  for (const a of grupo.acciones) for (const e of a.ejemplos) lineas.push(`  ${e}`);
  lineas.push("", `Ayuda de una acción: pnpm agentes ${grupo.nombre} <acción> --ayuda`);
  return lineas.join("\n");
}

/** Ayuda de una acción: uso, argumentos, opciones y ejemplos. */
export function ayudaAccion(grupo: GrupoDef, accion: AccionDef): string {
  const prefijo = grupo.accionImplicita ? `pnpm agentes ${grupo.nombre}` : `pnpm agentes ${grupo.nombre} ${accion.nombre}`;
  const posicionales = accion.posicionales.map((p) => `<${p}>`).join(" ");
  const opciones = accion.opciones.length > 0 ? " [opciones]" : "";
  const lineas = [
    `${prefijo}${posicionales ? " " + posicionales : ""}${opciones} [--json]`,
    "",
    accion.descripcion,
  ];
  if (accion.posicionales.length > 0 || accion.opciones.length > 0) {
    lineas.push("");
    if (accion.posicionales.length > 0) {
      lineas.push("Argumentos:");
      for (const p of accion.posicionales) lineas.push(`  <${p}>`);
    }
    if (accion.opciones.length > 0) {
      lineas.push("Opciones:");
      for (const o of accion.opciones) lineas.push(lineaOpcion(o));
    }
  }
  lineas.push("", "Opciones globales: --json (una línea JSON por resultado), --ayuda.", "", "Ejemplos:");
  for (const e of accion.ejemplos) lineas.push(`  ${e}`);
  return lineas.join("\n");
}
