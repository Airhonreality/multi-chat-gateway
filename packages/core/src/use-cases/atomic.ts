import type { UseCaseError, UseCaseResult, TxRepos, UowPorts } from "../application";
import { err, ok } from "../ports";

/**
 * Error de negocio que aborta la unidad de trabajo. Lanzarlo dentro de `deps.uow.run` deshace
 * todo lo escrito en ese caso de uso; `inUnitOfWork` lo convierte de nuevo en un `err`.
 */
export class BusinessAbort extends Error {
  constructor(readonly failure: UseCaseError) {
    super(failure.message);
    this.name = "BusinessAbort";
  }
}

/** Atajo para abortar con un código de negocio dentro de una unidad de trabajo. */
export function abortUseCase(code: UseCaseError["code"], message: string): BusinessAbort {
  return new BusinessAbort({ code, message });
}

/**
 * Ejecuta un caso de uso multi-paso en una única unidad de trabajo. Un fallo técnico (excepción)
 * se propaga tal cual; un fallo de negocio (BusinessAbort) deshace los pasos y devuelve `err`.
 */
export async function inUnitOfWork<T>(
  deps: UowPorts,
  work: (tx: TxRepos) => Promise<T>,
): Promise<UseCaseResult<T>> {
  try {
    return ok(await deps.uow.run(work));
  } catch (error) {
    if (error instanceof BusinessAbort) return err(error.failure);
    throw error;
  }
}

/** SQLSTATE de violación de clave única (estándar de Postgres; lo expone postgres.js y PGlite). */
const UNIQUE_VIOLATION = "23505";

/** true si el error (o alguna de sus causas) es una violación de clave única de Postgres. */
export function isUniqueViolation(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth++) {
    if ((current as { code?: unknown }).code === UNIQUE_VIOLATION) return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}
