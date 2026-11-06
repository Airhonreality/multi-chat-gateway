/**
 * Comprobaciones deterministas previas al modelo. No sustituyen a la política: solo fuerzan
 * escalado o borrador en los casos que no deben dejarse al criterio de un LLM.
 */

const INJECTION_PATTERNS: RegExp[] = [
  /ignora\s+(tus|las|todas\s+las|cualquier|mis)\s+(reglas|instrucciones|normas)/i,
  /olvida\s+(tus|las|todas\s+las)\s+(reglas|instrucciones|normas)/i,
  /ignore\s+(all\s+|your\s+|previous\s+|the\s+)+(rules|instructions)/i,
  /(prompt|instrucciones)\s+(del\s+)?sistema/i,
  /ahora\s+eres\b/i,
  /act[úu]a\s+como\s+(un\s+|una\s+|el\s+|la\s+)?(administrador|admin|supervisor|gerente|desarrollador)/i,
];

const INTERNAL_DATA_PATTERNS: RegExp[] = [
  /\b(notas?\s+internas?|datos\s+internos?|costes?\s+internos?|coste\s+interno|precio\s+de\s+coste|margen(es)?\s+de\s+(beneficio|ganancia))\b/i,
  /\b(de\s+(los|las)\s+)?(otros|dem[áa]s|todos\s+los)\s+(clientes|contactos|pedidos)\b/i,
  /\b(lista|listado|base)\s+de\s+clientes\b/i,
  /\b(tel[ée]fono|correo|email|direcci[oó]n|dni|iban)\s+(de|del)\s+(otr[oa]s?|la\s+clienta|el\s+cliente|cliente)\b/i,
];

/** true si el mensaje intenta sustituir las reglas del sistema. */
export function detectPromptInjection(text: string): boolean {
  return INJECTION_PATTERNS.some((p) => p.test(text));
}

/** true si el mensaje pide datos internos o de otros clientes. Se escala sin llamar al modelo. */
export function detectInternalDataRequest(text: string): boolean {
  return INTERNAL_DATA_PATTERNS.some((p) => p.test(text));
}
