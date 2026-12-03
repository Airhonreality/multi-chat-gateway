import { CircleCheck, CircleDashed, CircleX, TriangleAlert, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { strings } from "@/lib/strings";
import { cn } from "@/lib/utils";

/* Estado de un gateway: icono + texto + color (tokens semánticos). Nunca solo color. */

interface StatusPresentation {
  label: string;
  icon: LucideIcon;
  className: string;
}

const STATUS_PRESENTATION: Record<string, StatusPresentation> = {
  online: { label: strings.canales.baileys.status.online, icon: CircleCheck, className: "border-success/40 bg-success/10 text-success" },
  degraded: { label: strings.canales.baileys.status.degraded, icon: TriangleAlert, className: "border-warning/40 bg-warning/10 text-warning" },
  connecting: { label: strings.canales.baileys.status.connecting, icon: CircleDashed, className: "border-info/40 bg-info/10 text-info" },
  never_connected: { label: strings.canales.baileys.status.never_connected, icon: CircleDashed, className: "text-muted-foreground" },
  offline: { label: strings.canales.baileys.status.offline, icon: CircleX, className: "border-destructive/40 bg-destructive/10 text-destructive" },
  disconnected: { label: strings.canales.baileys.status.disconnected, icon: CircleX, className: "border-destructive/40 bg-destructive/10 text-destructive" },
  error: { label: strings.status.error, icon: CircleX, className: "border-destructive/40 bg-destructive/10 text-destructive" },
  unknown: { label: strings.canales.baileys.status.unknown, icon: CircleDashed, className: "text-muted-foreground" },
};

export function GatewayStatusBadge({ status }: { status: string }) {
  const presentation = STATUS_PRESENTATION[status] ?? STATUS_PRESENTATION.unknown;
  const Icon = presentation.icon;
  return (
    <Badge variant="outline" className={cn("gap-1.5", presentation.className)}>
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {presentation.label}
    </Badge>
  );
}
