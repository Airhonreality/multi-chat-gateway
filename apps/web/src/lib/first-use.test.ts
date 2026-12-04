import { describe, expect, it } from "vitest";
import type { InstanceRepository } from "@agency/db";
import {
  crearPrimeraOrganizacion,
  destinoRegistro,
  destinoSinOrganizacion,
  primerUsoDesde,
  RegistroPrimerUsoInput,
} from "./first-use";

/* Primer uso (sin organización). Decisiones puras y la guarda de crearPrimeraOrganizacion con un repositorio
   falso: no abre base. El recorrido real (raíz → /registro, cierre tras crear) está en
   tests/e2e/setup-wizard.spec.ts (primer uso en el navegador). */

const DATOS = {
  organizationName: "Mi agencia",
  name: "Ana Pérez",
  email: "ana@example.com",
  password: "clave-larga-12345",
};

function repositorioConEstado(status: "pending" | "owner_created" | "completed" | null) {
  const llamadas: string[] = [];
  const repo = {
    getInstallation: async () => (status ? { status, completedAt: null } : null),
    createOwner: async () => {
      llamadas.push("createOwner");
      throw new Error("no debe llegar aquí");
    },
  };
  return { repo: repo as unknown as InstanceRepository, llamadas };
}

describe("primer uso · estado de la instalación", () => {
  it("sin fila o en pending no hay organización todavía", () => {
    expect(primerUsoDesde(null)).toBe("sin_organizacion");
    expect(primerUsoDesde(undefined)).toBe("sin_organizacion");
    expect(primerUsoDesde("pending")).toBe("sin_organizacion");
  });

  it("con propietario creado o instalación completa ya existe una organización", () => {
    expect(primerUsoDesde("owner_created")).toBe("con_organizacion");
    expect(primerUsoDesde("completed")).toBe("con_organizacion");
  });
});

describe("primer uso · redirect de la raíz y de las rutas de acceso", () => {
  it("sin organización, la raíz y el acceso van a /registro", () => {
    expect(destinoSinOrganizacion("sin_organizacion")).toBe("/registro");
  });

  it("con organización o en mock no hay redirección de primer uso", () => {
    expect(destinoSinOrganizacion("con_organizacion")).toBeNull();
    expect(destinoSinOrganizacion("no_live")).toBeNull();
  });
});

describe("primer uso · cierre de /registro", () => {
  it("con una organización ya creada, /registro se cierra y manda a /acceso con el aviso", () => {
    expect(destinoRegistro("con_organizacion")).toBe("/acceso?motivo=organizacion-existente");
  });

  it("sin organización muestra el formulario; en mock no hay registro y va a /acceso", () => {
    expect(destinoRegistro("sin_organizacion")).toBeNull();
    expect(destinoRegistro("no_live")).toBe("/acceso");
  });

  it("no crea ninguna organización si ya existe una, y responde ya_existe sin escribir", async () => {
    const { repo, llamadas } = repositorioConEstado("completed");
    const res = await crearPrimeraOrganizacion(repo, DATOS);
    expect(res).toEqual({ ok: false, code: "ya_existe" });
    expect(llamadas).toEqual([]);
  });
});

describe("primer uso · datos del formulario", () => {
  it("exige contraseña de al menos 12 caracteres", () => {
    expect(RegistroPrimerUsoInput.safeParse({ ...DATOS, password: "x".repeat(11) }).success).toBe(false);
    expect(RegistroPrimerUsoInput.safeParse({ ...DATOS, password: "x".repeat(12) }).success).toBe(true);
  });

  it("exige correo válido, nombre y nombre de organización", () => {
    expect(RegistroPrimerUsoInput.safeParse({ ...DATOS, email: "ana-sin-arroba" }).success).toBe(false);
    expect(RegistroPrimerUsoInput.safeParse({ ...DATOS, name: "A" }).success).toBe(false);
    expect(RegistroPrimerUsoInput.safeParse({ ...DATOS, organizationName: "" }).success).toBe(false);
  });
});
