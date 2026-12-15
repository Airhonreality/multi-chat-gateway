-- D-02: contraseña temporal pendiente para operadores invitados o con restablecimiento.
-- Default false: las cuentas existentes no quedan obligadas a cambiar la contraseña.
ALTER TABLE "user" ADD COLUMN "must_change_password" boolean DEFAULT false NOT NULL;
