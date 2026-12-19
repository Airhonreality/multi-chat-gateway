import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { signLocalMedia } from "../../src/lib/history/local-media-signature";
import { E2E_SERVERS } from "./helpers";

/*
 * Subida local de medios (PUT /api/media-local) con cuerpos grandes. El proxy de Next almacena en búfer 10 MB por
 * defecto: un medio de 13 MB llegaba truncado a la ruta y fallaba con CHECKSUM_MISMATCH (422), de forma determinista.
 * Servidor propio con MEDIA_HMAC_SECRET (playwright.config.ts). En mock no hay almacenamiento: una subida completa
 * supera la firma y la comprobación del sha256 y llega al paso de almacenamiento, que responde 501 HISTORY_NOT_WIRED.
 * Un 422 significa que el cuerpo llegó truncado.
 */

const BASE = E2E_SERVERS.mediaLocal;
const SECRETO = "prueba-no-real-media-hmac-secreto-0123456789";
const ORG = "0b8f3a52-1c2d-4e5f-8a9b-0c1d2e3f4a5b";

/** URL firmada para PUT de un contenido: la clave lleva el sha256 real de los bytes. */
function urlFirmada(bytes: Buffer): string {
  const sha = createHash("sha256").update(bytes).digest("hex");
  const clave = `media/${ORG}/${sha}`;
  const expira = Math.floor(Date.now() / 1000) + 600;
  const firma = signLocalMedia(SECRETO, "PUT", clave, expira);
  return `${BASE}/api/media-local/${clave}?exp=${expira}&sig=${firma}`;
}

test.describe("subida local de medios grandes", () => {
  test("un medio de 13 MB llega completo: no se trunca en el proxy ni falla la comprobación del sha256", async ({ request }) => {
    // 13.341.673 bytes: el tamaño del medio que el gateway no pudo subir (límite de 10 MB del proxy por defecto).
    const bytes = Buffer.alloc(13_341_673, 0x5a);

    const response = await request.put(urlFirmada(bytes), {
      data: bytes,
      headers: { "content-type": "image/jpeg" },
    });

    expect(response.status(), "422 = el cuerpo llegó truncado y el sha256 no coincide").not.toBe(422);
    expect(response.status()).toBe(501);
    expect((await response.json()).error.code).toBe("HISTORY_NOT_WIRED");
  });

  test("control: un medio pequeño llega al mismo paso de almacenamiento", async ({ request }) => {
    const bytes = Buffer.alloc(1024, 0x5a);

    const response = await request.put(urlFirmada(bytes), {
      data: bytes,
      headers: { "content-type": "image/jpeg" },
    });

    expect(response.status()).toBe(501);
  });
});
