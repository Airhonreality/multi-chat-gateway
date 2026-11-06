import type {
  ApplicationPorts,
  CreateQuoteInput,
  CreateQuoteOutput,
  QuoteRepository,
  UseCaseResult,
} from "../application";
import type { Quote, QuoteLine } from "../domain";
import { err, ok } from "../ports";
import type { RuntimeDeps } from "./messaging";

/**
 * Crea una cotización en borrador desde una conversación. Cada línea copia el precio vigente
 * del catálogo en ese instante; los cambios posteriores en el catálogo no la alteran.
 * El impuesto queda en 0 hasta que exista el motor de reglas fiscales (F3).
 */
export async function createQuote(
  input: CreateQuoteInput,
  deps: Pick<ApplicationPorts, "conversations" | "contacts" | "catalog"> &
    RuntimeDeps & { quotes: QuoteRepository },
): Promise<UseCaseResult<CreateQuoteOutput>> {
  if (input.lines.length === 0) {
    return err({ code: "EMPTY_QUOTE", message: "La cotización no tiene líneas" });
  }

  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });
  if (!conversation.contactId) {
    return err({ code: "NO_CONTACT", message: "La conversación no está vinculada a un contacto" });
  }
  const contact = await deps.contacts.findById(conversation.contactId, input.organizationId);
  if (!contact) return err({ code: "NO_CONTACT", message: "El contacto de la conversación no existe" });

  const lines: QuoteLine[] = [];
  for (const requested of input.lines) {
    if (!Number.isInteger(requested.quantity) || requested.quantity <= 0) {
      return err({ code: "INVALID_QUANTITY", message: "La cantidad debe ser un entero positivo" });
    }
    const item = await deps.catalog.getById(requested.catalogItemId, input.organizationId);
    if (!item) {
      return err({ code: "CATALOG_ITEM_NOT_FOUND", message: `Producto ${requested.catalogItemId} no encontrado` });
    }
    if (item.status !== "active") {
      return err({ code: "CATALOG_ITEM_UNAVAILABLE", message: `"${item.name}" no está disponible` });
    }
    if (item.priceMinor === null || item.currency === null) {
      return err({ code: "PRICE_UNAVAILABLE", message: `"${item.name}" no tiene precio` });
    }
    const first = lines[0];
    if (first && first.currency !== item.currency) {
      return err({ code: "CURRENCY_MISMATCH", message: "Todas las líneas deben estar en la misma moneda" });
    }
    lines.push({
      catalogItemId: item.id,
      sku: item.sku,
      name: item.name,
      unit: item.unit,
      quantity: requested.quantity,
      unitPriceMinor: item.priceMinor,
      currency: item.currency,
      lineTotalMinor: item.priceMinor * BigInt(requested.quantity),
    });
  }

  const subtotalMinor = lines.reduce((sum, line) => sum + line.lineTotalMinor, BigInt(0));
  const taxMinor = BigInt(0);
  const now = deps.clock.now();
  const quote: Quote = {
    id: deps.ids.next(),
    organizationId: input.organizationId,
    contactId: contact.id,
    projectId: contact.projectId,
    status: "draft",
    currency: lines[0]!.currency,
    subtotalMinor,
    taxMinor,
    totalMinor: subtotalMinor + taxMinor,
    lines,
    validUntil: input.validUntil,
    createdByMembershipId: input.actorMembershipId,
    createdAt: now,
    updatedAt: now,
  };
  await deps.quotes.save(quote);
  return ok({ quote });
}
