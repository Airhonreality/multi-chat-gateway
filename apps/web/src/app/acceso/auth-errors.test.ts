import { describe, expect, it } from "vitest";
import { describeSignInFailure, installationPendingNotice, mostrarEnlaceRegistro, validateLoginFields } from "./auth-errors";

describe("describeSignInFailure", () => {
  it("todo aviso tiene título y mensaje no vacíos", () => {
    for (const status of [0, 400, 401, 403, 404, 429, 500, 503]) {
      const notice = describeSignInFailure(status, undefined);
      expect(notice.title.trim().length).toBeGreaterThan(0);
      expect(notice.message.trim().length).toBeGreaterThan(0);
      expect(notice.tone).toBe("error");
    }
  });

  it("credenciales incorrectas: mismo mensaje para cualquier correo", () => {
    expect(describeSignInFailure(401, { error: { code: "INVALID_EMAIL_OR_PASSWORD" } }).message).toBe(
      "Correo o contraseña no válidos.",
    );
  });

  it("demasiados intentos y cuenta bloqueada tienen mensaje propio", () => {
    expect(describeSignInFailure(429, null).title).toBe("Demasiados intentos");
    expect(describeSignInFailure(403, null).title).toBe("Cuenta bloqueada");
  });

  it("base de datos no disponible frente a configuración incompleta", () => {
    expect(describeSignInFailure(503, { error: { code: "AUTH_NOT_CONFIGURED", reason: "database" } }).title).toBe("Base de datos no disponible");
    expect(describeSignInFailure(503, { error: { code: "AUTH_NOT_CONFIGURED", reason: "not_configured" } }).title).toBe("Acceso no disponible");
  });

  it("error inesperado: código corto de soporte, sin texto interno del servidor", () => {
    const notice = describeSignInFailure(500, { error: { code: "stack trace at /srv/app.js:10" }, message: "secreto" });
    expect(notice.title).toBe("Error inesperado");
    expect(notice.code).toBe("AUTH-500");
    expect(notice.message).not.toContain("secreto");
  });

  it("sin respuesta del servidor es un problema de conexión", () => {
    expect(describeSignInFailure(0, null).title).toBe("Sin conexión");
  });

  it("instalación pendiente enlaza a /setup", () => {
    expect(installationPendingNotice().action).toEqual({ href: "/setup", label: "Ir a la instalación" });
  });
});

describe("validateLoginFields", () => {
  it("marca cada campo vacío o con correo no válido", () => {
    expect(validateLoginFields("", "")).toEqual({
      email: "Escribe tu correo electrónico.",
      password: "Escribe tu contraseña.",
    });
    expect(validateLoginFields("ana@", "x").email).toBe("Revisa el correo: debe tener la forma nombre@dominio.com.");
    expect(validateLoginFields("ana@dominio.es", "x")).toEqual({});
  });
});

describe("mostrarEnlaceRegistro (CG-19)", () => {
  it("solo sin organización; con organización o sin base live no se ofrece crear cuenta", () => {
    expect(mostrarEnlaceRegistro("sin_organizacion")).toBe(true);
    expect(mostrarEnlaceRegistro("con_organizacion")).toBe(false);
    expect(mostrarEnlaceRegistro("no_live")).toBe(false);
  });
});
