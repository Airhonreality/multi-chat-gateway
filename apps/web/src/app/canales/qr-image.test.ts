import { describe, expect, it } from "vitest";
import { qrComoImagen } from "./qr-image";

describe("qrComoImagen", () => {
  it("convierte el texto del QR en una imagen PNG escaneable", async () => {
    const imagen = await qrComoImagen("2@ejemplo-de-qr-de-prueba,abc,def");
    expect(imagen.startsWith("data:image/png;base64,")).toBe(true);
    expect(imagen.length).toBeGreaterThan(200);
  });

  it("no vuelve a codificar una imagen que ya lo es", async () => {
    const ya = "data:image/png;base64,AAAA";
    expect(await qrComoImagen(ya)).toBe(ya);
  });
});
