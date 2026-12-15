import { boolean, index, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/*
 * Tablas de Better Auth 1.7.18 (E12, hallazgo B; docs/decisions/e12-seguridad.md).
 *
 * Nombres de modelo y de propiedad fijados por Better Auth (`user`, `session`, `account`,
 * `verification`; propiedades en camelCase). El adaptador Drizzle las localiza por esas claves.
 *
 * Sin RLS, a propósito:
 *   - No llevan `organization_id`: son identidad global de la instancia. Una persona puede
 *     pertenecer a varias organizaciones (memberships), así que no tienen organización propia.
 *   - Se leen antes de que exista contexto de organización (la sesión decide cuál es).
 *   - El rol de aplicación `app_user` no recibe ningún GRANT sobre ellas (ver la migración
 *     0003): las peticiones de usuario no pueden leer ni escribir credenciales. Solo el adaptador
 *     de autenticación, con la conexión de servicio, accede a estas tablas.
 *   - La relación con la organización se resuelve con `app_membership_for_user` (migración 0003),
 *     que sí respeta `memberships` por su organización.
 */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /**
   * Contraseña temporal pendiente (D-02). Se pone al invitar o restablecer y la app obliga a cambiarla
   * antes de entrar a la bandeja. Se borra al cambiar la contraseña. Es propiedad de la identidad, no
   * de la membresía: el usuario tiene una sola credencial.
   */
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (t) => [index("session_user_id_idx").on(t.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    /** Hash de contraseña (credencial "credential"). Nunca se escribe en claro. */
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("account_user_id_idx").on(t.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("verification_identifier_idx").on(t.identifier)],
);

/** Esquema que se pasa al adaptador Drizzle de Better Auth. */
export const authSchema = { user, session, account, verification };
