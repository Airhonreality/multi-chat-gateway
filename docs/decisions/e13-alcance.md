# E13 · Alcance del producto (decisión del titular, 2026-11-06)

## Teleología

El producto es **administración de mensajes + IA**: una bandeja de transacción de mensajes que responde con IA y que el operador supervisa. No es un ERP, ni un SaaS, ni un CRM completo.

## Decisiones (versión 2, 2026-11-06, reemplaza a la anterior)

**Alcance actual: mensajería + IA.** Solo esto se construye ahora:

1. Canales de mensajería (`cloud-api`, `baileys-gateway` local; `instagram-graph` queda en el plan como canal, sin prioridad).
2. Bandeja, aprobación humana, automode y realtime.
3. IA como cadena de prompts que produce texto (sin herramientas de negocio).
4. Administración desde la UI: `/setup`, secretos de nivel 1, canales, configuración de IA.

**Diferido (no se construye ahora):**
- Conector `rest_api` como fuente de datos. Se revisará cuando se decida el siguiente paso.

**Fuera del sistema (retirado del plan):**
- Conectores `postgres_readonly`, `google_sheets`, `csv_upload`, `document_upload`, `webhook_push`.
- Panel de frescura de fuentes. Se mantiene solo la regla de seguridad de la IA (`DATA_STALE`, `04-ia-y-fuentes.md` §6.6).
- CRM: pipeline de etapas, proyectos, notas, etiquetas, segmentos de bandeja, exportación, búsqueda sobre proyectos y catálogo.
- Cotizaciones y motor de precios.
- Base de conocimiento para la IA (`document_chunks`, `docs_search`).
- Herramientas de IA de negocio: `catalog_search`, `catalog_get`, `quote_preview`, `docs_search`, `project_status`.

**Capa futura (no es parte de este producto todavía):** capacidades de la IA. Un puerto especializado conecta la bandeja con un agente externo real (Claude Code en terminal, o el ecosistema del cliente: su Drive, su Linux, etc.). El disparo sale del workflow de mensajes; el agente externo consulta documentos u opera. Se diseñará aparte, sin contaminar el núcleo de mensajería.

## Cambios en documentos

- `docs/04-ia-y-fuentes.md` §6 (fuentes), §6.6 (frescura).
- `docs/05-plan-implementacion.md` F3, F4 (herramientas de negocio) y F5.
- `docs/07-plan-maestro.md` E10 y E11.
- `docs/01-arquitectura.md` (estructura de `packages/connectors`).

## Código existente (NO eliminado todavía)

Lo construido sigue en el repo, pero fuera del alcance: `packages/sources` (CSV/JSON y REST), el CRM en `packages/core/src/crm` y sus tablas (migración 0002), cotizaciones y motor de precios, y las herramientas de IA de negocio. Eliminarlo requiere una ola de limpieza con migración (quitar tablas y enums) que se hará solo con confirmación explícita.

## Escenario de mock

El escenario `datos-desactualizados` (E2) se mantiene: prueba la regla de seguridad de la IA, no el panel. Si se elimina el mock de fuentes, se eliminará con la limpieza.
