import type { Role } from "./policy";

/** Sesión resuelta para una petición. Las rutas usan `organizationId` y `membershipId` de aquí. */
export interface Session {
  userId: string;
  organizationId: string;
  membershipId: string;
  role: Role;
  source: "mock-session-port" | "better-auth";
}
