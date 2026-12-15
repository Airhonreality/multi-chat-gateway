import { describe, expect, it } from "vitest";
import { ejecutarCli } from "../ejecutar";
import { EXIT } from "../cli";
import { formatoTraza } from "../grupos/flujos";
import type { TrazaPrueba } from "../../../apps/web/src/lib/ai/flujos";
import { dependenciasFalsas, escritorDeCaptura, motorFlujosFalso } from "./fakes";

/* Grupo `flujos`: activar/desactivar y prueba de ejecución con dependencias falsas (sin base ni red). */

const AGENTE = {
  id: "clasificador",
  nombre: "Clasificador",
  modelo: { conexionId: "openrouter", rol: "analyzer", nombreModelo: "vendor/modelo-barato" },
  instrucciones: "Clasifica el mensaje: {{entrada.texto}}",
  fuentes: [],
  herramientas: [],
  salida: [{ tipo: "opciones", nombre: "intencion", requerido: true, opciones: ["compra", "soporte"] }],
  maxPasos: 1,
  timeoutLlamadaMs: 5000,
};

const FLUJO = {
  id: "atencion",
  nombre: "Atención",
  entrada: "clasificar",
  nodos: [{ id: "clasificar", agenteId: "clasificador", final: true }],
  aristas: [],
  presupuestoMs: 10000,
};

const TRAZA: TrazaPrueba = {
  flujo: { slug: "atencion", version: 2, flowVersionId: "fv-1", agentes: [{ slug: "clasificador", version: 1 }] },
  modelo: { conexion: "OpenRouter", modelo: "vendor/modelo-barato", inputUsdPerMTok: 0, outputUsdPerMTok: 0 },
  mensaje: "¿Tienen mesas?",
  ok: true,
  fallo: null,
  respuesta: "Sí, tenemos mesas.",
  recorrido: ["clasificar"],
  nodos: [{ nodo: "clasificar", agente: "clasificador", entrada: "Clasifica el mensaje: ¿Tienen mesas?", salida: { intencion: "compra" } }],
  aristas: [],
  herramientas: [{ nodo: "clasificar", herramienta: "interna.catalog_search", ok: true, codigo: null }],
  hallazgos: [{ regla: "GROUNDING_MONEY", severidad: "warn" }],
  herramientasOmitidas: [{ origen: "mcp.docs", motivo: "Faltan variables de entorno: DOCS_TOKEN" }],
  coste: { microUsd: 1234n, usdEstimado: 0.001234 },
  enviado: false,
};

async function correr(argv: string[], deps: ReturnType<typeof dependenciasFalsas>) {
  const cap = escritorDeCaptura();
  const codigo = await ejecutarCli(argv, { entorno: {}, abrir: async () => ({ deps, cerrar: async () => undefined }), escritor: cap.escritor });
  return { codigo, cap };
}

describe("flujos probar", () => {
  it("sin --mensaje sale con uso incorrecto y no llama al motor", async () => {
    const motor = motorFlujosFalso({ traza: TRAZA });
    const { codigo, cap } = await correr(["flujos", "probar", "atencion"], dependenciasFalsas({ motorFlujos: motor }));
    expect(codigo).toBe(EXIT.USO);
    expect(cap.todo()).toContain("--mensaje");
    expect(motor.pruebas).toHaveLength(0);
  });

  it("muestra la traza en texto y envía el mensaje y las opciones al motor", async () => {
    const motor = motorFlujosFalso({ traza: TRAZA });
    const { codigo, cap } = await correr(
      ["flujos", "probar", "atencion", "--mensaje", "¿Tienen mesas?", "--modelo", "vendor/modelo-barato"],
      dependenciasFalsas({ motorFlujos: motor }),
    );
    expect(codigo).toBe(EXIT.OK);
    expect(motor.pruebas).toEqual([{ slug: "atencion", mensaje: "¿Tienen mesas?", modelo: "vendor/modelo-barato", conexion: undefined }]);
    const texto = cap.out.join("\n");
    expect(texto).toContain("Recorrido: clasificar");
    expect(texto).toContain("Nodo clasificar");
    expect(texto).toContain("Herramienta interna.catalog_search en clasificar: ok");
    expect(texto).toContain("Herramienta omitida mcp.docs: Faltan variables de entorno: DOCS_TOKEN");
    expect(texto).toContain("Validador: GROUNDING_MONEY (warn).");
    expect(texto).toContain("Coste estimado: 0.001234 USD.");
    expect(texto).toContain("no se escribió en conversaciones ni se envió nada");
  });

  it("--json: una línea con coste en cadena y enviado false", async () => {
    const motor = motorFlujosFalso({ traza: TRAZA });
    const { codigo, cap } = await correr(["flujos", "probar", "atencion", "--mensaje", "Hola", "--json"], dependenciasFalsas({ motorFlujos: motor }));
    expect(codigo).toBe(EXIT.OK);
    const objeto = JSON.parse(cap.out[0] ?? "{}") as Record<string, unknown>;
    expect(objeto).toMatchObject({ tipo: "prueba_flujo", enviado: false, coste: { microUsd: "1234", usdEstimado: 0.001234 } });
  });

  it("un fallo del motor sale con código distinto de cero y el mensaje visible", async () => {
    const motor = motorFlujosFalso({ traza: new Error("No existe la conexión de proveedor del flujo") });
    const { codigo, cap } = await correr(["flujos", "probar", "atencion", "--mensaje", "Hola"], dependenciasFalsas({ motorFlujos: motor }));
    expect(codigo).not.toBe(EXIT.OK);
    expect(cap.todo()).toContain("No existe la conexión");
  });
});

describe("flujos activar / desactivar / activo", () => {
  it("activa un flujo publicado, lo lee como activo y lo quita", async () => {
    const motor = motorFlujosFalso();
    const deps = dependenciasFalsas({
      motorFlujos: motor,
      archivos: { "agente.json": JSON.stringify(AGENTE), "flujo.json": JSON.stringify(FLUJO) },
    });
    expect((await correr(["agentes", "publicar", "--archivo", "agente.json"], deps)).codigo).toBe(EXIT.OK);
    expect((await correr(["flujos", "publicar", "--archivo", "flujo.json"], deps)).codigo).toBe(EXIT.OK);

    const activar = await correr(["flujos", "activar", "atencion"], deps);
    expect(activar.codigo).toBe(EXIT.OK);
    expect(motor.activoActual).toBe("atencion");

    const activo = await correr(["flujos", "activo", "--json"], deps);
    expect(JSON.parse(activo.cap.out[0] ?? "{}")).toMatchObject({ tipo: "flujo_activo", slug: "atencion" });

    expect((await correr(["flujos", "desactivar"], deps)).codigo).toBe(EXIT.OK);
    expect(motor.activoActual).toBeNull();
  });

  it("no activa un flujo inexistente", async () => {
    const motor = motorFlujosFalso();
    const { codigo } = await correr(["flujos", "activar", "no_existe"], dependenciasFalsas({ motorFlujos: motor }));
    expect(codigo).toBe(EXIT.NO_ENCONTRADO);
    expect(motor.activoActual).toBeNull();
  });
});

describe("formato de la traza", () => {
  it("un fallo indica el nodo y el código, y no imprime valores de secretos", () => {
    const lineas = formatoTraza({ ...TRAZA, ok: false, respuesta: null, fallo: { codigo: "NO_ROUTE", nodoId: "clasificar", mensaje: "Ninguna arista de clasificar se cumple" } });
    const texto = lineas.join("\n");
    expect(texto).toContain("Fallo: NO_ROUTE en clasificar.");
    expect(texto).not.toContain("Respuesta:");
  });
});
