import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { crearServidorPrueba } from "./servidor-prueba";

/** Punto de entrada del servidor de prueba por stdio. Se lanza como proceso hijo desde las pruebas. */
async function main(): Promise<void> {
  const servidor = crearServidorPrueba();
  await servidor.connect(new StdioServerTransport());
}

void main();
