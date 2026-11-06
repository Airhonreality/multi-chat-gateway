import { Rest } from "ably";
import { AblyRealtimeError } from "./errors";

/**
 * Subconjunto del cliente REST de Ably que usa el adaptador. Es la costura para las pruebas: el
 * adaptador recibe cualquier objeto con esta forma (un simulado en las pruebas, `Rest` en
 * producción) y nunca crea su propia conexión.
 */
export interface AblyClientLike {
  /** Publica `data` con el nombre `name` en el canal `channel`. */
  publish(channel: string, name: string, data: unknown): Promise<void>;
  /** Firma un TokenRequest con capacidades restringidas. No concede más de lo pedido. */
  createTokenRequest(params: { capability: string; ttl: number }): Promise<unknown>;
}

/**
 * Cliente REST real sobre la API key (`appId.keyId:secret`). La clave se pasa al SDK y no se
 * guarda en el objeto devuelto ni se escribe en ningún log. El SDK no abre conexiones con solo
 * construirse.
 */
export function createAblyRestClient(apiKey: string): AblyClientLike {
  let rest: Rest;
  try {
    rest = new Rest({ key: apiKey });
  } catch {
    // El mensaje del SDK puede citar la clave: no se reenvía.
    throw new AblyRealtimeError("CLIENT_INIT_FAILED", "No se pudo crear el cliente de Ably (revisa ABLY_API_KEY)");
  }
  return {
    async publish(channel, name, data) {
      await rest.channels.get(channel).publish(name, data);
    },
    async createTokenRequest(params) {
      return rest.auth.createTokenRequest({ capability: params.capability, ttl: params.ttl });
    },
  };
}
