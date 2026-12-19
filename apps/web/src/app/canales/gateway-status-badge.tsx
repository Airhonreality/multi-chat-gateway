import { CircleCheck, CircleDashed, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { strings } from "@/lib/strings";
import { cn } from "@/lib/utils";
import type { VistaTarjeta } from "./tarjeta-estado";

/* Insignia de la tarjeta de WhatsApp: icono + texto + color (tokens semánticos). Nunca solo color. */

interface VistaPresentation {
  icon: LucideIcon;
  className: string;
}

const VISTA_PRESENTATION: Record<VistaTarjeta, VistaPresentation> = {
  conectado: { icon: CircleCheck, className: "border-success/40 bg-success/10 text-success" },
  escanear: { icon: CircleDashed, className: "border-info/40 bg-info/10 text-info" },
  aprobacion: { icon: CircleDashed, className: "border-info/40 bg-info/10 text-info" },
  sin_conectar: { icon: CircleX, className: "border-border bg-muted text-muted-foreground" },
  atencion: { icon: TriangleAlert, className: "border-warning/40 bg-warning/10 text-warning" },
};

export function VistaBadge({ vista }: { vista: VistaTarjeta }) {
  const presentation = VISTA_PRESENTATION[vista];
  const Icon = presentation.icon;
  return (
    <Badge variant="outline" className={cn("gap-1.5", presentation.className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {strings.canales.baileys.tarjeta.etiqueta[vista]}
    </Badge>
  );
}
