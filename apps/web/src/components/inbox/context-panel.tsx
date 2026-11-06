"use client";

import { strings } from "@/lib/strings";
import { Badge } from "@/components/ui/badge";
import type { ContactContext } from "./three-column-inbox";

interface ContextPanelProps {
  contact: ContactContext;
}

export function ContextPanel({ contact }: ContextPanelProps) {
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
                <Badge variant="secondary" className="text-[10px]">
                  {contact.segment}
                </Badge>
              </dd>
            </div>
            {contact.stage && <Row label={c.stage} value={contact.stage} />}
            {contact.project && <Row label={c.project} value={contact.project} />}
          </dl>
        </section>

        {contact.tags.length > 0 && (
          <section className="space-y-3">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{c.tags}</h3>
            <div className="flex flex-wrap gap-2">
              {contact.tags.map((tag) => (
                <Badge key={tag} variant="outline" className="text-[10px]">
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

function Row({ label, value }: { label: string; value: string | null }) {
  return (
    <div className="flex justify-between gap-4 text-sm">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="truncate text-right">{value ?? strings.common.emptyValue}</dd>
    </div>
  );
}
