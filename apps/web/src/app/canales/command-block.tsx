"use client";

import { useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { strings } from "@/lib/strings";

const WIZARD = strings.canales.baileys.wizard;

/**
 * Comando listo para copiar. Puede llevar el código de emparejamiento: es lo único sensible que se
 * muestra, y solo al operador que lo genera (D1). No se guarda en el cliente más allá de esta vista.
 */
export function CommandBlock({ label, command, expiresText }: { label: string; command: string; expiresText?: string }) {
  const [copied, setCopied] = useState<"idle" | "ok" | "error">("idle");

  async function copy() {
    try {
      await window.navigator.clipboard.writeText(command);
      setCopied("ok");
    } catch {
      setCopied("error");
    }
  }

  return (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      <div className="flex items-start gap-2">
        <pre className="flex-1 overflow-x-auto rounded-md border border-border bg-muted p-3 text-xs font-mono text-foreground whitespace-pre-wrap break-all">
          {command}
        </pre>
        <Button type="button" size="sm" variant="outline" onClick={() => void copy()} className="shrink-0">
          {copied === "ok" ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          {WIZARD.copy}
        </Button>
      </div>
      <p role="status" className="text-xs text-muted-foreground">
        {copied === "ok" ? WIZARD.copied : copied === "error" ? WIZARD.copyError : ""}
      </p>
      {expiresText ? <p className="text-xs text-muted-foreground">{expiresText}</p> : null}
    </div>
  );
}
