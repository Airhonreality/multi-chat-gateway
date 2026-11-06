import type { ApplicationPorts, CatalogRepository, QuoteRepository } from "../application";
import type { Quote, QuoteLine } from "../domain";
import { err, ok, type Clock, type IdGenerator, type Result } from "../ports";
import { priceQuote, type PricingPolicy } from "../pricing";

/**
 * Emisión de cotización con líneas congeladas (docs/02, 8; docs/04, 6.8). Cada línea copia
 * precio, descripción y SKU del catálogo en ese instante. Después, los cambios en el catálogo o
 * en la fuente no tocan la cotización: el repositorio guarda la copia, no una referencia.
 * El importe sale del motor de precios; el impuesto lo fija la política de la organización.
 * Sustituye a createQuote (use-cases/quotes.ts) para cotizaciones con descuentos y descripción.
 */

export interface FrozenQuoteLine extends QuoteLine {
  description: string | null;
  discountBp: number;
  discountMinor: bigint;
}

export type IssuedQuote = Quote & { lines: FrozenQuoteLine[] };

export interface IssueQuoteInput {
  organizationId: string;
  conversationId: string;
  lines: Array<{ catalogItemId: string; quantity: number; requestedDiscountBp?: number }>;
  validUntil: Date | null;
  actorMembershipId: string | null;
}

export interface IssueQuoteError {
  code: string;
  message: string;
}

export interface IssueQuoteDeps {
  conversations: ApplicationPorts["conversations"];
  contacts: ApplicationPorts["contacts"];
  catalog: CatalogRepository;
  quotes: QuoteRepository;
  pricing: { policyFor(organizationId: string): Promise<PricingPolicy> };
  clock: Clock;
  ids: IdGenerator;
}

export async function issueQuote(input: IssueQuoteInput, deps: IssueQuoteDeps): Promise<Result<{ quote: IssuedQuote }, IssueQuoteError>> {
  if (input.lines.length === 0) return err({ code: "EMPTY_QUOTE", message: "La cotización no tiene líneas" });

  const conversation = await deps.conversations.findById(input.conversationId, input.organizationId);
  if (!conversation) return err({ code: "NOT_FOUND", message: "Conversación no encontrada" });
  if (!conversation.contactId) return err({ code: "NO_CONTACT", message: "La conversación no está vinculada a un contacto" });
  const contact = await deps.contacts.findById(conversation.contactId, input.organizationId);
  if (!contact) return err({ code: "NO_CONTACT", message: "El contacto de la conversación no existe" });

  const policy = await deps.pricing.policyFor(input.organizationId);
  const items = [];
  for (const requested of input.lines) {
    const item = await deps.catalog.getById(requested.catalogItemId, input.organizationId);
    if (!item) return err({ code: "CATALOG_ITEM_NOT_FOUND", message: `Producto ${requested.catalogItemId} no encontrado` });
    if (item.status !== "active") return err({ code: "CATALOG_ITEM_UNAVAILABLE", message: `"${item.name}" no está disponible` });
    if (item.priceMinor === null || item.currency === null) return err({ code: "PRICE_UNAVAILABLE", message: `"${item.name}" no tiene precio` });
    items.push({ item, requested });
  }

  const priced = priceQuote(
    items.map(({ item, requested }) => ({
      unitPriceMinor: item.priceMinor as bigint,
      quantity: requested.quantity,
      currency: item.currency as string,
      ...(requested.requestedDiscountBp === undefined ? {} : { requestedDiscountBp: requested.requestedDiscountBp }),
    })),
    policy,
  );
  if (!priced.ok) return err({ code: priced.error.code, message: priced.error.message });

  const lines: FrozenQuoteLine[] = items.map(({ item }, index) => {
    const line = priced.value.lines[index]!;
    return {
      catalogItemId: item.id,
      sku: item.sku,
      name: item.name,
      description: item.description,
      unit: item.unit,
      quantity: line.quantity,
      unitPriceMinor: line.unitPriceMinor,
      currency: policy.currency,
      lineTotalMinor: line.netMinor,
      discountBp: line.discountBp,
      discountMinor: line.discountMinor,
    };
  });

  const now = deps.clock.now();
  const quote: IssuedQuote = {
    id: deps.ids.next(),
    organizationId: input.organizationId,
    contactId: contact.id,
    projectId: contact.projectId,
    status: "draft",
    currency: policy.currency,
    subtotalMinor: priced.value.subtotalMinor,
    taxMinor: priced.value.taxMinor,
    totalMinor: priced.value.totalMinor,
    lines,
    validUntil: input.validUntil,
    createdByMembershipId: input.actorMembershipId,
    createdAt: now,
    updatedAt: now,
  };
  await deps.quotes.save(quote);
  return ok({ quote });
}
