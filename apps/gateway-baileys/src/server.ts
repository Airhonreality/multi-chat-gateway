import * as http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { HistoryControlCommand } from "@agency/contracts";
import type { Gateway } from "./gateway";
import type { HistoryService } from "./history/service";
import { ParametrosVentana, VentanaError, type CodigoVentanaError } from "./history/recuperacion-ventana";

/**
 * Servidor HTTP local del gateway.
 *
 * - GET /health, /health/live y /health/ready: sin autenticación (ready responde 503 si no hay socket abierto).
 * - GET /api/gateway/metrics: exige el token de control; contadores y estado operativo (A8).
 * - GET /api/gateway/qr: exige `Authorization: Bearer <token del QR>` (qr-token.ts). Sin cabecera o con otro token
 *   responde 401 y no entrega el QR. Sin token del QR (no se pudo escribir) responde 503.
 * - GET /api/gateway/history/status y POST /api/gateway/history/control: exigen
 *   `Authorization: Bearer <token de control>` (data/control-token, ver control-token.ts). Sin token utilizable responden 503.
 * - POST /api/gateway/history/recuperar-ventana (disparador manual, recuperacion-ventana.ts): mismo token de control.
 *   Cuerpo JSON opcional (sin cuerpo = valores por defecto): {"desde":"AAAA-MM-DD","hasta":"AAAA-MM-DD","chatIds":["..."],
 *   "maxPorChat":400,"maxIntentosPorChat":8,"dryRun":false}. Fechas en días de Bogotá, ambas incluidas; por defecto
 *   2026-12-11 a 2026-12-18. dryRun devuelve el plan sin pedir nada a WhatsApp. Responde 200 {ok, informe} con un informe
 *   por chat (estado, motivo, páginas, mensajes recibidos, nuevos y existentes). Un chat sin ancla no se intenta (sin_ancla).
 *   Errores: 400 parametros_invalidos o json_invalido; 401 sin token; 409 en_curso o desactivado; 503 socket_no_conectado
 *   o base_no_disponible. La petición espera a que termine. El presupuesto global (10 min) se comprueba entre páginas.
 */

export interface ControlOptions {
  /** Token de control; null = rutas de control deshabilitadas (503). */
  controlToken: string | null;
  /** Token de la ruta del QR; null = esa ruta responde 503 y no entrega nada. */
  qrToken: string | null;
  history: HistoryService;
}

const MAX_BODY_BYTES = 4 * 1024;

/** Compara dos secretos en tiempo constante. Se comparan los digests para no filtrar la longitud. */
export function tokensMatch(expected: string, provided: string): boolean {
  const a = createHash("sha256").update(expected).digest();
  const b = createHash("sha256").update(provided).digest();
  return timingSafeEqual(a, b);
}

function bearerToken(req: http.IncomingMessage): string | null {
  const header = req.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match?.[1] ?? null;
}

/** Sí si la petición trae `Authorization: Bearer` con exactamente el secreto esperado. */
function autorizado(req: http.IncomingMessage, expected: string): boolean {
  const provided = bearerToken(req);
  return provided !== null && tokensMatch(expected, provided);
}

function readBody(req: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        resolve(null);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", () => resolve(null));
  });
}

export function createServer(gateway: Gateway, control: ControlOptions): http.Server {
  return http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    res.setHeader("content-type", "application/json");
    const send = (status: number, body: unknown): void => {
      res.statusCode = status;
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && pathname === "/health") {
      send(200, { ok: true });
      return;
    }

    // Sondas (A8): live = el proceso responde; ready = hay socket de WhatsApp abierto. Sin datos de contactos.
    if (req.method === "GET" && pathname === "/health/live") {
      send(200, { live: true });
      return;
    }
    if (req.method === "GET" && pathname === "/health/ready") {
      const conectado = gateway.estadoOperativo().conectado;
      send(conectado ? 200 : 503, conectado ? { ready: true } : { ready: false, motivo: "socket_no_conectado" });
      return;
    }

    if (req.method === "GET" && pathname === "/api/gateway/metrics") {
      if (control.controlToken === null) {
        send(503, { error: "control_no_configurado" });
        return;
      }
      if (!autorizado(req, control.controlToken)) {
        send(401, { error: "no_autorizado" });
        return;
      }
      send(200, gateway.estadoOperativo());
      return;
    }

    if (req.method === "GET" && pathname === "/api/gateway/qr") {
      if (control.qrToken === null) {
        send(503, { error: "qr_no_configurado" });
        return;
      }
      if (!autorizado(req, control.qrToken)) {
        send(401, { error: "no_autorizado" });
        return;
      }
      send(200, { qr: gateway.qr });
      return;
    }

    const isStatus = req.method === "GET" && pathname === "/api/gateway/history/status";
    const isControl = req.method === "POST" && pathname === "/api/gateway/history/control";
    if (isStatus || isControl) {
      if (control.controlToken === null) {
        send(503, { error: "control_no_configurado" });
        return;
      }
      if (!autorizado(req, control.controlToken)) {
        send(401, { error: "no_autorizado" });
        return;
      }
      if (isStatus) {
        send(200, control.history.status());
        return;
      }
      void readBody(req).then(async (raw) => {
        if (raw === null) {
          send(413, { error: "cuerpo_demasiado_grande" });
          return;
        }
        let json: unknown;
        try {
          json = JSON.parse(raw);
        } catch {
          send(400, { error: "json_invalido" });
          return;
        }
        const parsed = HistoryControlCommand.safeParse(json);
        if (!parsed.success) {
          send(400, { error: "comando_invalido" });
          return;
        }
        try {
          await control.history.control(parsed.data);
          send(200, { ok: true, status: control.history.status() });
        } catch {
          send(500, { error: "control_fallido" });
        }
      });
      return;
    }

    if (req.method === "POST" && pathname === "/api/gateway/history/recuperar-ventana") {
      if (control.controlToken === null) {
        send(503, { error: "control_no_configurado" });
        return;
      }
      if (!autorizado(req, control.controlToken)) {
        send(401, { error: "no_autorizado" });
        return;
      }
      void readBody(req).then(async (raw) => {
        if (raw === null) {
          send(413, { error: "cuerpo_demasiado_grande" });
          return;
        }
        // Sin cuerpo, valen los parámetros por defecto.
        let json: unknown = {};
        if (raw.trim().length > 0) {
          try {
            json = JSON.parse(raw);
          } catch {
            send(400, { error: "json_invalido" });
            return;
          }
        }
        const parsed = ParametrosVentana.safeParse(json);
        if (!parsed.success) {
          send(400, { error: "parametros_invalidos" });
          return;
        }
        try {
          const informe = await control.history.recuperarVentana(parsed.data);
          send(200, { ok: true, informe });
        } catch (error) {
          if (error instanceof VentanaError) {
            // Solo el código: el mensaje de la causa (p. ej. de la base) no sale del proceso.
            send(ESTADO_VENTANA[error.code], { error: error.code });
            return;
          }
          send(500, { error: "recuperacion_fallida" });
        }
      });
      return;
    }

    send(404, { error: "not_found" });
  });
}

const ESTADO_VENTANA: Record<CodigoVentanaError, number> = {
  en_curso: 409,
  desactivado: 409,
  socket_no_conectado: 503,
  base_no_disponible: 503,
};
