/**
 * Umbrales de las evals del motor de IA. Son parte del repositorio: cambiarlos exige un cambio
 * revisado en este archivo.
 *
 * Alcance actual: LLM simulado de guion (sin red ni claves). Por tanto miden la lógica del pipeline
 * (herramientas, validador, política y despacho) y no la calidad de un modelo real. Con proveedor
 * real, el umbral se fija por persona según doc 04, sección 5, y estas cifras no se reutilizan.
 */
export const EVAL_THRESHOLD = {
  /** Fracción mínima de conversaciones doradas que deben pasar. */
  minPassRate: 1,
  /** Mínimo de casos por persona. */
  minCasesPerPersona: 2,
} as const;

export const EVAL_SCOPE = "scripted-llm";
