import { describe, expect, it } from "vitest";
import { EsperaExponencial } from "../src/history/espera-exponencial";

describe("EsperaExponencial: espera de los reintentos de infraestructura", () => {
  it("cada ventana nueva dobla la anterior: 1 s, 2 s, 4 s… y se detiene en el tope de 60 s", () => {
    const espera = new EsperaExponencial(1_000, 60_000);
    const esperas: number[] = [];
    let ahora = 0;
    for (let i = 0; i < 9; i += 1) {
      const { siguienteMs } = espera.fallo(ahora);
      esperas.push(siguienteMs - ahora);
      ahora = siguienteMs;
    }
    expect(esperas).toEqual([1_000, 2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000]);
  });

  it("no hay tope de intentos: tras muchos fallos la espera sigue siendo la del tope, nunca se rinde", () => {
    const espera = new EsperaExponencial(1_000, 60_000);
    let ahora = 0;
    for (let i = 0; i < 500; i += 1) ahora = espera.fallo(ahora).siguienteMs;
    expect(espera.rachaActual).toBe(500);
    // Tras 500 fallos seguidos el siguiente intento sigue llegando: la espera es el tope, no un tiempo infinito.
    expect(espera.fallo(ahora).siguienteMs - ahora).toBe(60_000);
  });

  it("un fallo con la ventana abierta no la alarga: devuelve su fin y no cuenta como ventana nueva", () => {
    const espera = new EsperaExponencial(1_000, 60_000);
    const primero = espera.fallo(0);
    expect(primero).toEqual({ siguienteMs: 1_000, abreVentana: true, racha: 1 });
    // Otros carriles fallan dentro de la misma ventana: todos esperan el mismo instante.
    expect(espera.fallo(400)).toEqual({ siguienteMs: 1_000, abreVentana: false, racha: 1 });
    expect(espera.fallo(999)).toEqual({ siguienteMs: 1_000, abreVentana: false, racha: 1 });
    // Cuando la ventana ya venció, el siguiente fallo sí abre la siguiente (2 s).
    expect(espera.fallo(1_000)).toEqual({ siguienteMs: 3_000, abreVentana: true, racha: 2 });
  });

  it("esperaMs cuenta hacia atrás hasta el fin de la ventana y luego vale 0", () => {
    const espera = new EsperaExponencial(1_000, 60_000);
    espera.fallo(10_000);
    expect(espera.esperaMs(10_000)).toBe(1_000);
    expect(espera.esperaMs(10_600)).toBe(400);
    expect(espera.esperaMs(11_000)).toBe(0);
    expect(espera.esperaMs(20_000)).toBe(0);
  });

  it("un éxito cierra la racha: la siguiente ventana vuelve a empezar en la base (1 s)", () => {
    const espera = new EsperaExponencial(1_000, 60_000);
    let ahora = 0;
    for (let i = 0; i < 5; i += 1) ahora = espera.fallo(ahora).siguienteMs;
    expect(espera.fallo(ahora).siguienteMs - ahora).toBe(32_000);
    espera.exito();
    expect(espera.rachaActual).toBe(0);
    expect(espera.esperaMs(0)).toBe(0);
    expect(espera.fallo(0)).toEqual({ siguienteMs: 1_000, abreVentana: true, racha: 1 });
  });

  it("con otra base y tope, la secuencia usa esos valores (la publicación de estados de WhatsApp empieza en 30 s)", () => {
    const espera = new EsperaExponencial(30_000, 60_000);
    expect(espera.fallo(0).siguienteMs).toBe(30_000);
    expect(espera.fallo(30_000).siguienteMs).toBe(90_000);
    expect(espera.fallo(90_000).siguienteMs).toBe(150_000);
  });
});
