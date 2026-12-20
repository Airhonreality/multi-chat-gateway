import { describe, expect, it } from "vitest";
import { esNombreProvisional, esNombreReal } from "../src/identity";
import {
  etapaNombres,
  ganaNombre,
  RANGO_FUENTE,
  resolverNombre,
  type NombreGuardado,
  type ObservacionNombre,
} from "../src/pipeline/nombres";

/**
 * Etapa de nombres (D2, DP2, DP3, C5): un nombre real gana a uno provisional, la prioridad es agenda > nombre de
 * chat > pushName, y el resultado no depende del orden de llegada. Un provisional nunca sustituye a un real (I-N1).
 */

const ANA = "identificador-ana";
const OTRO = "identificador-otro";

function obs(texto: string | null | undefined, fuente: ObservacionNombre["fuente"], marca: number, id = ANA): ObservacionNombre {
  return { id, texto, fuente, marca };
}

/** Todas las ordenaciones de una lista: el resultado tiene que ser el mismo en cada una. */
function permutaciones<T>(items: readonly T[]): T[][] {
  if (items.length <= 1) return [items.slice()];
  return items.flatMap((item, i) =>
    permutaciones([...items.slice(0, i), ...items.slice(i + 1)]).map((resto) => [item, ...resto]),
  );
}

describe("esNombreReal: la regla única de nombre real (DP3, I-N3)", () => {
  it.each([
    ["un nombre con letras", "Ana García"],
    ["un nombre con espacios alrededor", "  Ana García  "],
    ["un nombre con cifras", "Ana 2"],
    ["un nombre con signos", "Tienda @ centro"],
    ["un nombre entre paréntesis", "Ana (cliente)"],
  ])("acepta %s", (_descripcion, texto) => {
    expect(esNombreReal(texto)).toBe(true);
  });

  it.each([
    ["vacío", ""],
    ["solo espacios", "   "],
    ["la marca (sin nombre)", "(sin nombre)"],
    ["un handle", "@usuario"],
    ["un JID de dispositivo", "280293961420929@lid"],
    ["un JID de número", "573126314409@s.whatsapp.net"],
    ["un JID de grupo", "120363000000000000@g.us"],
    ["una lista de difusión", "1234@broadcast"],
    ["un teléfono internacional", "+57 312 631 4409"],
    ["un teléfono sin signo", "573126314409"],
    ["un número corto", "1234"],
  ])("no es nombre real: %s", (_descripcion, texto) => {
    expect(esNombreReal(texto)).toBe(false);
  });

  it("null y undefined no son nombre real", () => {
    expect(esNombreReal(null)).toBe(false);
    expect(esNombreReal(undefined)).toBe(false);
  });

  it("esNombreProvisional es exactamente lo contrario de esNombreReal", () => {
    for (const texto of ["Ana", "", "(sin nombre)", "1234", "+57 312 631 4409", "@x", null]) {
      expect(esNombreProvisional(texto)).toBe(!esNombreReal(texto));
    }
  });
});

describe("resolverNombre: un solo ganador por identificador (DP2)", () => {
  it("devuelve el texto recortado, con su fuente y su marca", () => {
    expect(resolverNombre([obs("  Ana García  ", "agenda", 7)])).toEqual({ texto: "Ana García", fuente: "agenda", marca: 7, rango: 3 });
  });

  it("la agenda gana al nombre de chat y al pushName, con independencia de la marca y del orden", () => {
    const agendaAntigua = obs("Ana García", "agenda", 1);
    const pushNameNuevo = obs("Ana", "pushName", 99);
    const chatNuevo = obs("Ana chat", "chat", 98);
    for (const orden of permutaciones([agendaAntigua, pushNameNuevo, chatNuevo])) {
      expect(resolverNombre(orden)?.texto).toBe("Ana García");
    }
  });

  it("el nombre de chat (rango 2) gana al pushName (rango 1), con independencia de la marca y del orden", () => {
    const chat = obs("Ana chat", "chat", 1);
    const pushName = obs("Ana", "pushName", 99);
    for (const orden of permutaciones([chat, pushName])) {
      expect(resolverNombre(orden)?.fuente).toBe("chat");
    }
  });

  it("dentro del mismo rango gana la observación más reciente por marca del evento", () => {
    const vieja = obs("Ana", "pushName", 10);
    const nueva = obs("Ana Pérez", "pushName", 20);
    for (const orden of permutaciones([vieja, nueva])) {
      expect(resolverNombre(orden)).toEqual({ texto: "Ana Pérez", fuente: "pushName", marca: 20, rango: 1 });
    }
  });

  it("la marca manda sobre la longitud: una observación más nueva y más corta gana a una antigua más larga", () => {
    expect(resolverNombre([obs("Ana García", "pushName", 10), obs("Ana", "pushName", 20)])?.texto).toBe("Ana");
  });

  it("en empate de rango y marca gana el texto mayor en orden lexicográfico, con independencia del orden", () => {
    const corto = obs("Ana", "pushName", 5);
    const largo = obs("Ana García", "pushName", 5);
    for (const orden of permutaciones([corto, largo])) {
      expect(resolverNombre(orden)?.texto).toBe("Ana García");
    }
  });

  it("sin ninguna observación real devuelve null (se muestra el número, I-N2)", () => {
    expect(resolverNombre([obs("", "agenda", 1), obs("(sin nombre)", "pushName", 2), obs("@usuario", "chat", 3)])).toBeNull();
    expect(resolverNombre([])).toBeNull();
  });

  it("es idempotente: repetir las mismas observaciones no cambia el resultado", () => {
    const set = [obs("Ana", "pushName", 1), obs("Ana García", "agenda", 2)];
    expect(resolverNombre([...set, ...set])).toEqual(resolverNombre(set));
  });
});

describe("etapaNombres: un nombre real nunca se sustituye por uno provisional (C5, I-N1)", () => {
  it("un nombre real nunca se sustituye por uno provisional, en cualquier orden de llegada", () => {
    const real = obs("Ana García", "pushName", 10);
    const provisional = obs("@usuario", "agenda", 20);
    const ida = etapaNombres([real, provisional]).get(ANA);
    const vuelta = etapaNombres([provisional, real]).get(ANA);
    expect(vuelta).toEqual(ida);
    expect(ida?.texto).toBe("Ana García");
  });

  it("con cualquier provisional, de cualquier fuente y marca, el real sigue ganando", () => {
    const real = obs("Ana", "pushName", 1);
    const provisionales = [
      obs("", "agenda", 50),
      obs("(sin nombre)", "agenda", 50),
      obs("573126314409", "chat", 50),
      obs("573126314409@lid", "chat", 50),
    ];
    for (const provisional of provisionales) {
      for (const orden of permutaciones([real, provisional])) {
        expect(etapaNombres(orden).get(ANA)?.texto).toBe("Ana");
      }
    }
  });

  it("cada identificador canónico se resuelve por separado", () => {
    const resultado = etapaNombres([obs("Ana", "pushName", 1, ANA), obs("", "agenda", 2, OTRO)]);
    expect(resultado.get(ANA)?.texto).toBe("Ana");
    expect(resultado.get(OTRO)).toBeNull();
  });

  it("el resultado no depende del orden de llegada, con tres observaciones de tres fuentes", () => {
    const set = [obs("Ana", "pushName", 3), obs("Ana chat", "chat", 2), obs("Ana García", "agenda", 1)];
    const esperado = etapaNombres(set).get(ANA);
    expect(esperado?.texto).toBe("Ana García");
    for (const orden of permutaciones(set)) {
      expect(etapaNombres(orden).get(ANA)).toEqual(esperado);
    }
  });

  it("el nombre de chat y el de contacto, con el mismo identificador canónico, salen de la misma regla", () => {
    const set = [obs("Ana", "pushName", 1), obs("Ana chat", "chat", 2)];
    expect(etapaNombres(set).get(ANA)?.texto).toBe(resolverNombre(set)?.texto);
    expect(resolverNombre(set)?.texto).toBe("Ana chat");
  });

  it("normalización de nombres ya guardados: un handle o un número guardados no cuentan como nombre", () => {
    expect(etapaNombres([obs("@usuario", "agenda", 100)]).get(ANA)).toBeNull();
    expect(etapaNombres([obs("573126314409", "agenda", 100), obs("Ana", "pushName", 1)]).get(ANA)?.texto).toBe("Ana");
  });

  it("normalización de nombres ya guardados: el número y su alias @lid comparten identificador canónico", () => {
    // La etapa (b) asigna el mismo identificador canónico al número y a su @lid con mapeo; la etapa (c) los agrupa.
    const CANONICO = "+573126314409";
    const observaciones = [obs("", "agenda", 1, CANONICO), obs("Luis", "pushName", 2, CANONICO)];
    expect(etapaNombres(observaciones).get(CANONICO)?.texto).toBe("Luis");
  });
});

describe("rango y marca guardados por nombre: la regla de sustitución (DP2, unidad 2b)", () => {
  const guardado = (texto: string, rango: number | null, marca: number | null): NombreGuardado => ({ texto, rango, marca });

  /** Aplica las observaciones una a una, en el orden dado, con la regla de sustitución de un nombre guardado. */
  function aplicarEnOrden(observaciones: readonly ObservacionNombre[]): NombreGuardado | null {
    let actual: NombreGuardado | null = null;
    for (const observacion of observaciones) {
      const candidato = guardado((observacion.texto ?? "").trim(), RANGO_FUENTE[observacion.fuente], observacion.marca);
      if (ganaNombre(candidato, actual)) actual = candidato;
    }
    return actual;
  }

  it("el rango manda sobre la marca: una agenda (3) antigua gana a un pushName (1) más nuevo, en ambos sentidos", () => {
    const agenda = guardado("Ana García", 3, 1);
    const pushName = guardado("Ana", 1, 99);
    expect(ganaNombre(agenda, pushName)).toBe(true);
    expect(ganaNombre(pushName, agenda)).toBe(false);
  });

  it("dentro del mismo rango gana la marca más reciente, en ambos sentidos", () => {
    const vieja = guardado("Ana García", 1, 10);
    const nueva = guardado("Ana", 1, 20);
    expect(ganaNombre(nueva, vieja)).toBe(true);
    expect(ganaNombre(vieja, nueva)).toBe(false);
  });

  it("con el mismo rango y la misma marca gana el texto mayor en orden de código", () => {
    const corto = guardado("Ana", 2, 5);
    const largo = guardado("Ana García", 2, 5);
    expect(ganaNombre(largo, corto)).toBe(true);
    expect(ganaNombre(corto, largo)).toBe(false);
  });

  it("un nombre no se sustituye por sí mismo (idempotente)", () => {
    const nombre = guardado("Ana García", 3, 7);
    expect(ganaNombre(nombre, nombre)).toBe(false);
  });

  it("un heredado sin rango cuenta como 0: pierde contra cualquier real con rango, aunque su marca sea mayor", () => {
    const heredado = guardado("Ana García", null, 9_000);
    const pushName = guardado("Ana", 1, 1);
    expect(ganaNombre(pushName, heredado)).toBe(true);
    expect(ganaNombre(heredado, pushName)).toBe(false);
  });

  it("sin nombre guardado, o con uno provisional, gana cualquier real; un provisional nunca gana", () => {
    expect(ganaNombre(guardado("Ana", 1, 1), null)).toBe(true);
    expect(ganaNombre(guardado("Ana", 1, 1), guardado("@usuario", 3, 99))).toBe(true);
    expect(ganaNombre(guardado("@usuario", 3, 99), null)).toBe(false);
    expect(ganaNombre(guardado("573126314409", 3, 99), guardado("Ana", 1, 1))).toBe(false);
  });

  it("la secuencia da el mismo nombre en cualquier orden, y coincide con la función de conjunto", () => {
    const set = [obs("Ana", "pushName", 3), obs("Ana chat", "chat", 2), obs("Ana García", "agenda", 1), obs("Ana P", "pushName", 9)];
    const esperado = resolverNombre(set)?.texto;
    expect(esperado).toBe("Ana García");
    for (const orden of permutaciones(set)) {
      expect(aplicarEnOrden(orden)?.texto).toBe(esperado);
    }
  });

  it("[agenda, pushName] y [pushName, agenda] dan la agenda", () => {
    const agenda = obs("Ana García", "agenda", 1);
    const pushName = obs("Ana", "pushName", 50);
    expect(aplicarEnOrden([agenda, pushName])?.texto).toBe("Ana García");
    expect(aplicarEnOrden([pushName, agenda])?.texto).toBe("Ana García");
  });

  it("dos reales del mismo rango: gana la marca más reciente en ambos órdenes", () => {
    const vieja = obs("Ana", "pushName", 10);
    const nueva = obs("Ana Pérez", "pushName", 20);
    expect(aplicarEnOrden([vieja, nueva])).toEqual(guardado("Ana Pérez", 1, 20));
    expect(aplicarEnOrden([nueva, vieja])).toEqual(guardado("Ana Pérez", 1, 20));
  });

  it("un pushName (rango 1) con una agenda (rango 3): da el de rango 3 en ambos órdenes, aunque el pushName sea más reciente", () => {
    const pushName = obs("Ana", "pushName", 500);
    const agenda = obs("Ana García", "agenda", 1);
    expect(aplicarEnOrden([pushName, agenda])).toEqual(guardado("Ana García", 3, 1));
    expect(aplicarEnOrden([agenda, pushName])).toEqual(guardado("Ana García", 3, 1));
  });

  it("un heredado (rango 0 en la observación) pierde contra un pushName aunque su fuente sea la agenda", () => {
    const heredado: ObservacionNombre = { id: ANA, texto: "Ana García", fuente: "agenda", marca: 9_000, rango: 0 };
    const pushName = obs("Ana", "pushName", 1);
    expect(resolverNombre([heredado, pushName])?.texto).toBe("Ana");
    expect(resolverNombre([pushName, heredado])?.texto).toBe("Ana");
  });

  it("un nombre de chat (rango 2) devuelve su rango y la marca de su evento, no 0", () => {
    expect(resolverNombre([obs("Ana chat", "chat", 1234)])).toEqual({ texto: "Ana chat", fuente: "chat", marca: 1234, rango: 2 });
  });
});
