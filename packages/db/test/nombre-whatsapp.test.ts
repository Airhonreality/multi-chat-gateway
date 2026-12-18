import { describe, expect, it } from "vitest";
import { nombreRealWhatsapp } from "../src/nombre-whatsapp";

/** Regla única de "nombre real": lo que la base acepta como nombre de contacto o de chat. */
describe("nombreRealWhatsapp: qué cuenta como nombre real", () => {
  it.each([
    ["Ana García", "Ana García"],
    ["  Ana García  ", "Ana García"],
    ["Ana 2", "Ana 2"],
    ["Tienda @ centro", "Tienda @ centro"],
  ])("devuelve el nombre real %j como %j", (entrada, esperado) => {
    expect(nombreRealWhatsapp(entrada)).toBe(esperado);
  });

  it.each([
    ["handle de usuario", "@usuario"],
    ["JID de dispositivo", "573126314409@lid"],
    ["JID de número", "573126314409@s.whatsapp.net"],
    ["JID de grupo", "120363000000000000@g.us"],
    ["lista de difusión", "1234@broadcast"],
    ["marca de sin nombre", "(sin nombre)"],
    ["cadena vacía", ""],
    ["solo espacios", "   "],
    ["número en formato internacional", "+57 312 631 4409"],
    ["número sin signo", "573126314409"],
    ["número nacional", "3126314409"],
  ])("no es nombre: %s (%j)", (_descripcion, entrada) => {
    expect(nombreRealWhatsapp(entrada)).toBeNull();
  });

  it("null y undefined no son nombre", () => {
    expect(nombreRealWhatsapp(null)).toBeNull();
    expect(nombreRealWhatsapp(undefined)).toBeNull();
  });
});
