import QRCode from "qrcode";

/**
 * Convierte el texto del QR que entrega el gateway en una imagen PNG (data URL) que el teléfono puede
 * escanear. Si ya es una imagen, se devuelve tal cual.
 */
export async function qrComoImagen(texto: string): Promise<string> {
  if (texto.startsWith("data:image")) return texto;
  return QRCode.toDataURL(texto, { margin: 2, width: 280, errorCorrectionLevel: "M" });
}

