"use client";

import { strings } from "@/lib/strings";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { ContactContext } from "./three-column-inbox";

interface ContextPanelProps {
  contact: ContactContext;
}

export function ContextPanel({ contact }: ContextPanelProps) {
  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="p-4 border-b border-border bg-background">
        <h2 className="text-sm font-semibold">{strings.inbox.title}</h2>
        <p className="text-xs text-muted-foreground mt-1">
          {contact.name} · {contact.segment}
        </p>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-6">
        {/* Información de contacto */}
        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            Contacto
          </h3>
          <div className="space-y-2">
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Teléfono</span>
              <span>{contact.phone || "—"}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Email</span>
              <span>{contact.email || "—"}</span>
            </div>
            <div className="flex justify-between text-sm">
              <span className="text-muted-foreground">Segmento</span>
              <Badge variant="secondary" className="text-[10px]">
                {contact.segment}
              </Badge>
            </div>
            {contact.stage && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Etapa</span>
                <span>{contact.stage}</span>
              </div>
            )}
            {contact.project && (
              <div className="flex justify-between text-sm">
                <span className="text-muted-foreground">Proyecto</span>
                <span>{contact.project}</span>
              </div>
            )}
          </div>
        </div>

        {/* Etiquetas */}
        {contact.tags.length > 0 && (
          <div className="space-y-3">
            <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
              Etiquetas
            </h3>
            <div className="flex flex-wrap gap-2">
              {contact.tags.map((tag) => (
                <Badge key={tag} variant="outline" className="text-[10px]">
                  {tag}
                </Badge>
              ))}
            </div>
          </div>
        )}

        {/* Notas */}
        <div className="space-y-3">
          <h3 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">
            Notas internas
          </h3>
          {contact.notes ? (
            <div className="rounded-lg border border-input bg-muted p-4 text-sm">
              {contact.notes}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground italic">Sin notas internas.</p>
          )}
        </div>
      </div>

      {/* Footer actions */}
      <div className="p-4 border-t border-border bg-background">
        <Button variant="outline" className="w-full">
          {strings.conversation.attach}
        </Button>
      </div>
    </div>
  );
}
