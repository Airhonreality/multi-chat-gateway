import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { crearServidorPrueba } from "./servidor-prueba";

export interface ServidorHttpPrueba {
  /** URL MCP en bucle local, con puerto efímero. */
  url: string;
  cerrar(): Promise<void>;
}

/**
 * Arranca el servidor de prueba por HTTP en 127.0.0.1 con puerto efímero. Exige la cabecera
 * `Authorization: Bearer <token>`; sin ella responde 401. Modo sin estado: un servidor por petición.
 */
export async function arrancarServidorHttp(token: string): Promise<ServidorHttpPrueba> {
  const servidorHttp: Server = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(401).end();
      return;
    }
    const servidorMcp = crearServidorPrueba();
    const transporte = new StreamableHTTPServerTransport({});
    res.on("close", () => {
      void transporte.close();
      void servidorMcp.close();
    });
    await servidorMcp.connect(transporte);
    await transporte.handleRequest(req, res);
  });

  await new Promise<void>((resolver) => servidorHttp.listen(0, "127.0.0.1", () => resolver()));
  const puerto = (servidorHttp.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${puerto}/mcp`,
    cerrar: () =>
      new Promise<void>((resolver, rechazar) => {
        servidorHttp.close((error) => (error ? rechazar(error) : resolver()));
        servidorHttp.closeAllConnections();
      }),
  };
}
