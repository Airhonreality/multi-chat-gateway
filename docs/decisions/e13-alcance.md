# E13 · Alcance del producto (decisión del titular, 2026-11-06)

## Teleología

El producto es **administración de mensajes + IA**: una bandeja de transacción de mensajes que responde con IA y que el operador supervisa. No es un ERP, ni un SaaS, ni un CRM completo.

## Decisiones

1. **Conector de fuentes:** único conector en alcance, `rest_api`.
2. **Fuera de alcance (retirados del plan):** `postgres_readonly`, `google_sheets`, `csv_upload`, `document_upload`, `webhook_push`.
3. **Panel de frescura de fuentes:** fuera de alcance. Se mantiene la regla de seguridad de la IA (advertencia `DATA_STALE` y bloqueo de cifras de fuentes vencidas, `04-ia-y-fuentes.md` §6.6), que no es un panel.

## Cambios en documentos

- `docs/04-ia-y-fuentes.md` §6.2 (tabla de tipos) y §6.6 (frescura).
- `docs/05-plan-implementacion.md` F3 (entregables y criterios de salida).
- `docs/07-plan-maestro.md` E10 (entregables y puerta).
- `docs/01-arquitectura.md` (estructura de `packages/connectors`).

## Pendiente de confirmar (no decidido aquí)

1. **F5 CRM** (pipeline de etapas, proyectos, notas, etiquetas, segmentos, exportación CSV/JSON): ¿se mantiene o se retira por la teleología?
2. **Cotizaciones** (F3.5 y E10): ¿las necesita el flujo de atención o se retiran?
3. **Documentos y `docs_search`** (base de conocimiento para la IA sin conector de archivo): ¿se mantiene, y cómo se cargan sin `document_upload`?
4. **Código existente:** `packages/sources` tiene el conector de archivo CSV/JSON y el enum `data_source_kind` de la base los incluye. No se eliminan hasta que confirmes. Quitarlos del enum requiere una migración nueva.

## Escenario de mock

El escenario `datos-desactualizados` (E2) se mantiene: prueba la regla de seguridad de la IA, no el panel.
