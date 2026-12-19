import { describe, expect, it } from "vitest";
import { strings } from "@/lib/strings";
import { channelStateOf, headerConnection } from "./header-status";

describe("headerConnection", () => {
  it("no afirma conexión mientras la bandeja se está comprobando", () => {
    expect(headerConnection("loading", "conectado")).toEqual({ label: "Comprobando…", variant: "outline" });
  });

  it("un fallo al leer la bandeja no dice sin conexión: dice que no se pudo actualizar", () => {
    expect(headerConnection("error", "conectado")).toEqual({ label: "No se pudo actualizar", variant: "destructive" });
    expect(headerConnection("error", "sin_gateway").label).toBe("No se pudo actualizar");
  });

  it("sin conexión del navegador se muestra como sin conexión", () => {
    expect(headerConnection("disconnected", "conectado").label).toBe("Sin conexión");
  });

  it("muestra conectado solo cuando el canal confirma conexión", () => {
    expect(headerConnection("idle", "conectado").label).toBe(strings.status.online);
  });

  it("sin canal no dice conectado", () => {
    expect(headerConnection("idle", "none")).toEqual({ label: "Sin canal", variant: "outline" });
  });

  it("con canal que no responde muestra sin conexión", () => {
    expect(headerConnection("idle", "sin_gateway")).toEqual({ label: "Sin conectar", variant: "destructive" });
  });

  it("muestra el mismo estado que Canales: escanear QR, reconectando y revisar", () => {
    expect(headerConnection("idle", "escanear_qr")).toEqual({ label: "Escanea el código", variant: "outline" });
    expect(headerConnection("idle", "reconectando")).toEqual({ label: "Conectando…", variant: "outline" });
    expect(headerConnection("idle", "error")).toEqual({ label: "Necesita atención", variant: "destructive" });
  });

  it("sin dato del canal no afirma conexión", () => {
    expect(headerConnection("idle", "unchecked")).toEqual({ label: "Canal sin comprobar", variant: "outline" });
    expect(headerConnection("idle").label).not.toBe(strings.status.online);
  });
});

describe("channelStateOf", () => {
  it("sin ningún canal es 'none', aunque no haya gateway", () => {
    expect(channelStateOf({ hasChannel: false, gatewayOnline: null })).toBe("none");
    expect(channelStateOf({ hasChannel: false, gatewayOnline: false })).toBe("none");
  });

  it("sin forma de comprobar el gateway es 'unchecked'", () => {
    expect(channelStateOf({ hasChannel: true, gatewayOnline: null })).toBe("unchecked");
  });

  it("gateway online con latido reciente es 'conectado'; si no responde, 'sin_gateway'", () => {
    expect(channelStateOf({ hasChannel: true, gatewayOnline: true })).toBe("conectado");
    expect(channelStateOf({ hasChannel: true, gatewayOnline: false })).toBe("sin_gateway");
  });

  it("con estado único, el estado manda sobre el booleano de la lectura", () => {
    expect(channelStateOf({ hasChannel: true, gatewayOnline: false, estado: "reconectando" })).toBe("reconectando");
  });
});
