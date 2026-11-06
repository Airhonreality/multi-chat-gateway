import { describe, expect, it } from "vitest";
import { InboundEventV1 } from "@agency/contracts";
import { parseWebhook } from "../src/parse";
import { makeConfig, loadFixture } from "./helpers";
import { JSON_FIXTURE_NAMES } from "./fixture-names";

const cfg = makeConfig();

describe("parseo de webhooks de Meta a eventos", () => {
  it("convierte un mensaje de texto en InboundEventV1 con idempotencia por id de mensaje", async () => {
    const payload = JSON.parse(await loadFixture("webhook-text"));
    const res = parseWebhook(payload, cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.events).toHaveLength(1);
    const ev = res.events[0]!;
    expect(InboundEventV1.safeParse(ev).success).toBe(true);
    expect(ev.providerEventId).toBe("wamid.FICTICIO_TEXTO_0001");
    expect(ev.providerMessageId).toBe("wamid.FICTICIO_TEXTO_0001");
    expect(ev.externalContactId).toBe("5550000001");
    expect(ev.contactDisplayName).toBe("Cliente Ficticio");
    expect(ev.occurredAt).toBe("2026-01-01T00:00:00.000Z");
    expect(ev.content).toEqual({ type: "text", text: "Hola, quisiera una cotización de 10 puertas" });
    expect(ev.provider).toBe("cloud-api");
  });

  it("convierte los estados en actualizaciones de estado, no en eventos de entrada", async () => {
    const delivered = parseWebhook(JSON.parse(await loadFixture("webhook-status-delivered")), cfg);
    const read = parseWebhook(JSON.parse(await loadFixture("webhook-status-read")), cfg);
    expect(delivered.ok && delivered.events).toEqual([]);
    expect(delivered.ok && delivered.statuses).toEqual([
      {
        providerMessageId: "wamid.FICTICIO_SALIDA_0001",
        status: "delivered",
        occurredAt: "2026-01-01T00:01:00.000Z",
        recipientWaId: "5550000001",
      },
    ]);
    expect(read.ok && read.statuses[0]?.status).toBe("read");
  });

  it("incluye el código de error de un estado failed", async () => {
    const res = parseWebhook(JSON.parse(await loadFixture("webhook-status-failed")), cfg);
    expect(res.ok && res.statuses[0]).toMatchObject({ status: "failed", errorCode: "131047" });
  });

  it("parsea la respuesta a un botón de plantilla como interactive", async () => {
    const res = parseWebhook(JSON.parse(await loadFixture("webhook-template-reply")), cfg);
    expect(res.ok && res.events[0]?.content).toEqual({
      type: "interactive",
      replyId: "CONFIRMAR_VISITA",
      title: "Confirmar visita",
    });
  });

  it("parsea todos los fixtures grabados sin errores", async () => {
    for (const name of JSON_FIXTURE_NAMES) {
      const res = parseWebhook(JSON.parse(await loadFixture(name)), cfg);
      expect(res.ok, name).toBe(true);
    }
  });

  it("conserva como unsupported los tipos de mensaje no soportados, sin descartarlos", () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "100000000000000",
          changes: [
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "100000000000001" },
                messages: [{ from: "5550000001", id: "wamid.FICTICIO_STK_0001", timestamp: "1767225600", type: "sticker" }],
              },
            },
          ],
        },
      ],
    };
    const res = parseWebhook(payload, cfg);
    expect(res.ok && res.events[0]?.content).toEqual({ type: "unsupported", rawType: "sticker" });
  });

  it("ignora cambios de otros campos y mensajes de otro phone_number_id, con motivo", () => {
    const payload = {
      object: "whatsapp_business_account",
      entry: [
        {
          id: "100000000000000",
          changes: [
            { field: "account_update", value: { event: "ACCOUNT_UPDATE" } },
            {
              field: "messages",
              value: {
                metadata: { phone_number_id: "999999999999999" },
                messages: [{ from: "5550000001", id: "wamid.FICTICIO_OTRO", timestamp: "1767225600", type: "text", text: { body: "x" } }],
              },
            },
          ],
        },
      ],
    };
    const res = parseWebhook(payload, cfg);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.events).toEqual([]);
    expect(res.ignored).toEqual([{ reason: "field:account_update" }, { reason: "other-phone-number" }]);
  });

  it("ignora un cuerpo que no es de WhatsApp Business con motivo explícito", () => {
    const res = parseWebhook({ type: "unsupported", rawType: "x" }, cfg);
    expect(res).toEqual({ ok: true, events: [], statuses: [], ignored: [{ reason: "object-no-whatsapp" }] });
  });
});
