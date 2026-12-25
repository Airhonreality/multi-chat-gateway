import type { JobPort } from "@agency/core";

/** Evento que el relay del outbox programa al reintentar (B5): llega a la función `outbox-relay` a su hora. */
export const OUTBOX_KICK_EVENT = "outbox.kick";

/**
 * JobPort del contenedor en vivo (B5). `outbox.kick` se envía a Inngest con `ts` = hora del reintento, para no
 * esperar al cron de 10 min. El resto de eventos sigue en el puerto en proceso de siempre, sin cambios.
 * Si Inngest no responde, el error sale hacia el relay, que lo ignora: el cron de respaldo sigue activo.
 */
export class JobPortConKick implements JobPort {
  constructor(private readonly enProceso: JobPort) {}

  async emit(event: { id: string; name: string; data: unknown; at?: Date }): Promise<void> {
    if (event.name !== OUTBOX_KICK_EVENT) {
      await this.enProceso.emit(event);
      return;
    }
    // Import dinámico: el cliente de Inngest vive en functions.ts, que a su vez importa el runtime.
    const { inngest } = await import("./functions");
    await inngest.send({
      id: event.id,
      name: event.name,
      data: event.data as Record<string, unknown>,
      ts: event.at?.getTime(),
    });
  }
}
