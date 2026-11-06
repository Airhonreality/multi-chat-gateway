import type {
  ApplicationPorts,
  CreateQuoteInput,
  CreateQuoteOutput,
  QuoteRepository,
  UowPorts,
  UseCaseResult,
} from "../application";
import type { Quote, QuoteLine } from "../domain";
import { err } from "../ports";
import type { RuntimeDeps } from "./messaging";
import { abortUseCase, inUnitOfWork } from "./atomic";

/**
 * Crea una cotización en borrador desde una conversación. Cada línea copia el precio vigente
 * del catálogo en ese instante; los cambios posteriores en el catálogo no la alteran.
 * El impuesto queda en 0 hasta que exista el motor de reglas fiscales (F3).
 * Unidad de trabajo: lee conversación, contacto y catálogo y escribe la cotización en la misma transacción.
 */
export async function createQuote(
  input: CreateQuoteInput,
  deps: Pick<ApplicationPorts, "conversations" | "contacts" | "catalog"> &
    RuntimeDeps & { quotes: QuoteRepository } & UowPorts,
): Promise<UseCaseResult<CreateQuoteOutput>> {
  if (input.lines.length === 0) {
    return err({ code: "EMPTY_QUOTE", message: "La cotización no tiene líneas" });
  }
  return inUnitOfWork<CreateQuoteOutput>(deps, async (tx) => {
    const conversation = await tx.conversations.findById(input.conversationId, input.organizationId);
    if (!conversation) throw abortUseCase("NOT_FOUND", "Conversación no encontrada");
    if (!conversation.contactId) throw abortUseCase("NO_CONTACT", "La conversación no está vinculada a un contacto");
    const contact = await tx.contacts.findById(conversation.contactId, input.organizationId);
    if (!contact) throw abortUseCase("NO_CONTACT", "El contacto de la conversación no existe");

    const lines: QuoteLine[] = [];
    for (const requested of input.lines) {
      if (!Number.isInteger(requested.quantity) || requested.quantity <= 0) {
        throw abortUseCase("INVALID_QUANTITY", "La cantidad debe ser un entero positivo");
      }
      const item = await tx.catalog.getById(requested.catalogItemId, input.organizationId);
      if (!item) throw abortUseCase("CATALOG_ITEM_NOT_FOUND", `Producto ${requested.catalogItemId} no encontrado`);
      if (item.status !== "active") throw abortUseCase("CATALOG_ITEM_UNAVAILABLE", `"${item.name}" no está disponible`);
      if (item.priceMinor === null || item.currency === null) {
        throw abortUseCase("PRICE_UNAVAILABLE", `"${item.name}" no tiene precio`);
      }
      const first = lines[0];
      if (first && first.currency !== item.currency) {
        throw abortUseCase("CURRENCY_MISMATCH", "Todas las líneas deben estar en la misma moneda");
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
    await tx.quotes.save(quote);
    return { quote };
  });
}
