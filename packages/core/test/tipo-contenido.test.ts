import { describe, expect, it } from "vitest";
import type { InboundEventV1 } from "@agency/contracts";
import { tipoDeContenidoVivo, tipoDeMedio } from "../src/pipeline/tipo-contenido";

describe("vocabulario único del tipo de contenido guardado", () => {
  it("un medio en vivo se guarda con el tipo de su medio, nunca con 'media'", () => {
    const imagen: InboundEventV1["content"] = {
      type: "media",
      kind: "image",
      mediaRef: { url: "https://mmg.test/x.jpg", mimeType: "image/jpeg" },
      caption: null,
    };
    expect(tipoDeContenidoVivo(imagen)).toBe("image");
    expect(tipoDeContenidoVivo({ ...imagen, kind: "audio" })).toBe("audio");
    expect(tipoDeContenidoVivo({ ...imagen, kind: "video" })).toBe("video");
    expect(tipoDeContenidoVivo({ ...imagen, kind: "document" })).toBe("document");
  });

  it("los contenidos que no son medio conservan su tipo", () => {
    expect(tipoDeContenidoVivo({ type: "text", text: "hola" })).toBe("text");
    expect(tipoDeContenidoVivo({ type: "location", lat: 1, lng: 2, label: null })).toBe("location");
    expect(tipoDeContenidoVivo({ type: "unsupported", rawType: "x" })).toBe("unsupported");
  });

  it("un sticker del historial se guarda como imagen; el resto de medios usa su tipo", () => {
    expect(tipoDeMedio("sticker")).toBe("image");
    expect(tipoDeMedio("image")).toBe("image");
    expect(tipoDeMedio("audio")).toBe("audio");
    expect(tipoDeMedio("video")).toBe("video");
    expect(tipoDeMedio("document")).toBe("document");
  });
});
