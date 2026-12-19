import { describe, expect, it } from "vitest";
import { esPeticionLocal } from "./local-only";

const cabeceras = (init: Record<string, string>) => new Headers(init);

describe("esPeticionLocal", () => {
  it("acepta loopback en la cabecera Host, con o sin puerto", () => {
    expect(esPeticionLocal(cabeceras({ host: "127.0.0.1:50298" }))).toBe(true);
    expect(esPeticionLocal(cabeceras({ host: "localhost:50298" }))).toBe(true);
    expect(esPeticionLocal(cabeceras({ host: "[::1]:50298" }))).toBe(true);
  });

  it("rechaza hosts que no son loopback", () => {
    expect(esPeticionLocal(cabeceras({ host: "192.168.1.20:50298" }))).toBe(false);
    expect(esPeticionLocal(cabeceras({ host: "equipo.example.com" }))).toBe(false);
    expect(esPeticionLocal(cabeceras({}))).toBe(false);
  });

  it("rechaza peticiones que llegan por un proxy aunque el host sea local", () => {
    expect(esPeticionLocal(cabeceras({ host: "127.0.0.1:50298", "x-forwarded-for": "10.0.0.5" }))).toBe(false);
    expect(esPeticionLocal(cabeceras({ host: "localhost:50298", "x-forwarded-for": "::1", "x-forwarded-host": "localhost:50298" }))).toBe(true);
    expect(esPeticionLocal(cabeceras({ host: "localhost:50298", "x-real-ip": "10.0.0.5" }))).toBe(false);
  });
});
