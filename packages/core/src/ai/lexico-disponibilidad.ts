/**
 * Léxico de afirmaciones de negocio (disponibilidad, existencia, stock, plazo y precio) que el
 * validador determinista compara con los resultados de herramientas del turno.
 *
 * Son datos, no código: se editan aquí y cualquier cambio exige subir `version`, para que los
 * hallazgos registren contra qué versión se evaluaron. Los patrones se escriben sobre texto
 * normalizado (minúsculas y sin tildes, ver `normalizarTexto` en grounding.ts).
 */
export const LEXICO_DISPONIBILIDAD = {
  version: 1,

  /** Frases que afirman algo. Cada una tiene un id estable que aparece en el hallazgo. */
  afirmaciones: [
    { id: "tenemos", patron: "\\btenemos\\b(?! que\\b| en cuenta\\b)" },
    { id: "contamos_con", patron: "\\bcontamos con\\b" },
    { id: "hay_disponible", patron: "\\bhay (?:disponibles?|stock|existencias|unidades)\\b" },
    { id: "disponible", patron: "(?<!\\b(?:estamos|estaremos|estoy|estare) )\\bdisponibles?\\b" },
    { id: "en_stock", patron: "\\ben stock\\b" },
    { id: "existencias", patron: "\\bexistencias\\b" },
    { id: "plazo_entrega", patron: "\\b(?:entregamos|enviamos) en\\b" },
    { id: "podemos_entregar", patron: "\\bpodemos (?:entregar|enviar)\\b" },
    { id: "precio", patron: "\\bcuest(?:a|an)\\b|\\bel precio es\\b|\\btiene un precio\\b" },
  ],

  /**
   * Palabras que, si aparecen en la misma cláusula antes de la frase, la anulan ("no tenemos",
   * "sin stock"). La cláusula se corta en comas, punto y coma y las conjunciones de contraste.
   */
  supresores: ["no", "ni", "nunca", "jamas", "sin", "tampoco"],

  /** Conjunciones y signos que cierran la cláusula al buscar supresores. */
  limitesDeClausula: [",", ";", "\\bpero\\b", "\\baunque\\b", "\\bsino\\b", "\\bmientras\\b"],

  /** Palabras de la propia afirmación: no identifican un producto ni un servicio. */
  genericas: [
    "tenemos", "contamos", "hay", "disponible", "disponibles", "stock", "existencias",
    "unidades", "unidad", "entregamos", "enviamos", "podemos", "entregar", "enviar", "cuesta", "cuestan",
    "precio", "lo", "la", "las", "los", "le", "les", "nos", "se", "te", "me",
  ],

  /** Palabras vacías del español: nunca cuentan como término de identificación. */
  palabrasVacias: [
    "de", "del", "la", "el", "los", "las", "un", "una", "unos", "unas", "y", "o", "u", "en", "con",
    "para", "por", "que", "su", "sus", "al", "a", "es", "son", "hola", "buenas", "tardes",
    "tiene", "tienen", "aqui", "alli", "ahora", "hoy", "manana", "muy", "mas", "menos", "ya", "si",
    "como", "cuando", "tambien", "solo", "esta", "estan", "este", "estos", "estas",
    "bien", "gracias", "favor", "quiere", "quieres",
  ],
} as const;
