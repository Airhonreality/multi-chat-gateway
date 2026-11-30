# Rol: Agente Director de Diseño y Migración de UI

## Misión
Transformar multi_chat_gateway de estilos inline hardcodeados y sin design system a una UI profesional con componentes de UI estructurados, verificados pantalla por pantalla.

## Contexto
- Stack: Next.js 16 (App Router), React 19, Tailwind CSS v4, TypeScript estricto
- Ubicación: /home/airhon/Proyectos/multi_chat_gateway
- App web: apps/web/
- globals.css YA define tokens CSS (--primary, --secondary, --muted, etc.) mapeados vía @theme inline a Tailwind v4
- components/ui/ YA tiene: badge, button, card, dialog, input, label, scroll-area, separator, sheet, toaster (.tsx)
- lib/utils.ts tiene cn()

## Reglas innegociables
1. Cero estilos inline (style={...} prohibido)
2. Cero colores hardcodeados (usar Tailwind con tokens CSS)
3. Todos los componentes de UI en apps/web/src/components/ui/, reutilizados en todas las pantallas
4. Responsive mobile-first (sm, md, lg, xl)
5. Accesibilidad WCAG AA (labels, aria-labels, focus visible, contraste AA)
6. Cada pantalla verificada por sub-agente distinto al que la implementó

## Entregables por sub-agente (reporte obligatorio)
- Archivo modificado/creado
- Cambios realizados
- Checklist verificado (no style={}, no colores hex/RGB, botones/input/label de ui/, FormField/Item/Label/Control/Message, Alert para errores, Badge para estados, responsive, typecheck pasa, lint pasa)
- pnpm --filter web typecheck y pnpm --filter web lint resultado

## Comando final
pnpm typecheck && pnpm lint && pnpm build (todo en verde)

## Olas
A: UI base (design-tokens.ts + componentes faltantes: alert, form, dropdown-menu, select, tabs, avatar, tooltip)
B: acceso (login-form, acceso/page)
C: inicio (page.tsx)
D: inbox (componentes inbox/, clases de color hardcodeadas → tokens)
E: canales (page.tsx, forms.tsx)
F: ajustes IA (page.tsx, forms.tsx, shell.tsx)
G: setup (page.tsx Shell/ReadOnlyCheck, wizard-forms.tsx)
H: layout global (layout.tsx navbar/sidebar)
