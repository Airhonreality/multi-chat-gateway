"use client";

import { useEffect, useState } from "react";
import { strings } from "@/lib/strings";
import { Badge } from "@/components/ui/badge";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CATALOG_QUERY_MAX_LENGTH, type CatalogPickerHit } from "@/lib/catalog-search";
import type { ContactContext } from "./three-column-inbox";

/** Espera tras la última tecla antes de consultar el catálogo. */
const CATALOG_SEARCH_DEBOUNCE_MS = 250;

type CatalogSearchView =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "error" }
  | { status: "ready"; results: CatalogPickerHit[] };

interface ContextPanelProps {
  contact: ContactContext;
  /** Misma acción que "Mover etapa" en Cmd+K. Si no se pasa, no se muestra el botón. */
  onChangeStage?: () => void;
}

export function ContextPanel({ contact, onChangeStage }: ContextPanelProps) {
  const c = strings.context;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-b border-border bg-background p-4">
        <h2 className="text-sm font-semibold">{c.heading}</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {contact.name} · {contact.segment}
        </p>
      </div>

      <div className="min-h-0 flex-1 space-y-6 overflow-y-auto p-4">
        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {c.sectionContact}
          </h3>
          <dl className="space-y-2">
            <Row label={c.phone} value={contact.phone} />
            <Row label={c.email} value={contact.email} />
            <div className="flex justify-between text-sm">
              <dt className="text-muted-foreground">{c.segment}</dt>
              <dd>
                <Badge variant="secondary" className="text-xs">
                  {contact.segment}
                </Badge>
              </dd>
            </div>
            {contact.stage && <Row label={c.stage} value={contact.stage} />}
            {contact.project && <Row label={c.project} value={contact.project} />}
          </dl>
          {onChangeStage && (
            <Button variant="outline" size="sm" onClick={onChangeStage}>
              {c.changeStage}
            </Button>
          )}
        </section>

        {/* La conversación no enlaza el producto citado (CG-07, P-05): el buscador da el precio sin salir de la bandeja. */}
        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{c.sectionCatalog}</h3>
          <CatalogQuickSearch />
          <Button variant="outline" size="sm" asChild>
            <Link href="/catalog">{c.catalogLink}</Link>
          </Button>
        </section>

        {contact.tags.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{c.tags}</h3>
            <div className="flex flex-wrap gap-2">
              {contact.tags.map((tag) => (
                <Badge key={tag} variant="outline" className="text-xs">
                  {tag}
                </Badge>
              ))}
            </div>
          </section>
        )}

        <section className="space-y-3">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{c.notes}</h3>
          {contact.notes ? (
            <div className="rounded-lg border border-input bg-muted p-4 text-sm">{contact.notes}</div>
          ) : (
            <p className="text-xs italic text-muted-foreground">{c.noNotes}</p>
          )}
        </section>
      </div>
    </div>
  );
}

/** Buscador rápido de productos (hasta 5) con precio formateado. Consulta /api/catalog/search. */
function CatalogQuickSearch() {
  const c = strings.context;
  const [text, setText] = useState("");
  const [search, setSearch] = useState<CatalogSearchView>({ status: "idle" });
  const query = text.trim();

  useEffect(() => {
    if (query.length === 0) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setSearch({ status: "loading" });
      fetch(`/api/catalog/search?q=${encodeURIComponent(query)}`, { signal: controller.signal })
        .then(async (res) => {
          if (!res.ok) throw new Error(`catalog search ${res.status}`);
          const body = (await res.json()) as { results: CatalogPickerHit[] };
          setSearch({ status: "ready", results: body.results });
        })
        .catch(() => {
          if (!controller.signal.aborted) setSearch({ status: "error" });
        });
    }, CATALOG_SEARCH_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  // Sin texto no hay búsqueda activa: el estado guardado de una consulta anterior no se muestra.
  const view: CatalogSearchView = query.length === 0 ? { status: "idle" } : search;

  return (
    <div className="space-y-2">
      <Input
        type="search"
        aria-label={c.catalogSearchLabel}
        placeholder={c.catalogSearchPlaceholder}
        value={text}
        maxLength={CATALOG_QUERY_MAX_LENGTH}
        onChange={(event) => setText(event.target.value)}
        className="h-8 text-sm"
      />
      {view.status === "loading" && <p className="text-xs text-muted-foreground">{c.catalogSearching}</p>}
      {view.status === "error" && (
        <p role="alert" className="text-xs text-destructive">
          {c.catalogSearchError}
        </p>
      )}
      {view.status === "ready" && view.results.length === 0 && (
        <p className="text-xs italic text-muted-foreground">{c.catalogSearchEmpty}</p>
      )}
      {view.status === "ready" && view.results.length > 0 && (
        <ul className="space-y-2">
          {view.results.map((hit) => (
            <li key={hit.id} className="flex items-baseline justify-between gap-3 text-sm">
              <span className="truncate">{hit.name}</span>
              <span className="shrink-0 text-muted-foreground">{hit.priceLabel ?? strings.catalog.noPrice}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate text-right">{value ?? strings.common.emptyValue}</dd>
    </div>
  );
}
