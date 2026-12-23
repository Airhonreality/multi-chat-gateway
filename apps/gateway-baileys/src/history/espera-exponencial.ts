/**
 * Espera exponencial con tope para los reintentos del historial (fallos de infraestructura, publicación de progreso y
 * de estados de chat). Sin tope de intentos: un fallo nunca descarta un elemento (D103).
 *
 * Una «ventana» es el tiempo hasta el siguiente intento permitido. Cada fallo que abre una ventana nueva dobla la espera
 * anterior (base, 2·base, 4·base…) hasta `maxMs`. Un fallo que llega con la ventana ya abierta no la alarga: devuelve su
 * fin, así varios carriles que fallan a la vez cuentan como un único intento. Un éxito cierra la racha y la siguiente
 * ventana vuelve a empezar en `baseMs`.
 */
export class EsperaExponencial {
  private racha = 0;
  private finMs = 0;

  constructor(
    private readonly baseMs: number,
    private readonly maxMs: number,
  ) {}

  /**
   * Registra un fallo en `ahora` y devuelve el instante del siguiente intento permitido. `abreVentana` indica si este
   * fallo abrió una ventana nueva (el registro de la causa se hace solo entonces).
   */
  fallo(ahora: number): { siguienteMs: number; abreVentana: boolean; racha: number } {
    if (this.finMs > ahora) return { siguienteMs: this.finMs, abreVentana: false, racha: this.racha };
    this.racha += 1;
    // El exponente se acota para que la potencia no desborde; el tope ya lo limita.
    const espera = Math.min(this.baseMs * 2 ** Math.min(this.racha - 1, 30), this.maxMs);
    this.finMs = ahora + espera;
    return { siguienteMs: this.finMs, abreVentana: true, racha: this.racha };
  }

  /** Milisegundos que faltan para que venza la ventana abierta. 0 si no hay ninguna o ya venció. */
  esperaMs(ahora: number): number {
    return Math.max(0, this.finMs - ahora);
  }

  /** Un éxito cierra la racha: la siguiente ventana vuelve a empezar en `baseMs`. */
  exito(): void {
    this.racha = 0;
    this.finMs = 0;
  }

  /** Fallos consecutivos que abrieron ventana desde el último éxito. */
  get rachaActual(): number {
    return this.racha;
  }
}
