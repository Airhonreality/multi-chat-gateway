import type { Role } from "./policy";

/** Sesión resuelta para una petición. Las rutas usan `organizationId` y `membershipId` de aquí. */
export interface Session {
  userId: string;
  organizationId: string;
  membershipId: string;
  role: Role;
  /** Correo de la cuenta. Ausente o `null` si no hay (mock, o cuenta sin correo). Lo muestra el bloque de cuenta activa. */
  email?: string | null;
  source: "mock-session-port" | "better-auth";
}
