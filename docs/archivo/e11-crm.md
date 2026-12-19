# E11 · CRM comercial: pipeline auditado, segmentos y búsqueda global

Estado: **implementado en mock y en db (PGlite con RLS); pendiente de revisión de E4 para el flujo T5.**

## ⚠ Revisión de E4 requerida (flujo T5)

El flujo **T5 de E4** ("encontrar un cliente con Cmd+K y mover su etapa en el pipeline") ya existía como tarea de evaluación, pero en E3 solo se podía ver la etapa. Esta etapa añade el movimiento de etapa desde la paleta Cmd+K (`command-palette.tsx`, sección "Mover etapa"). Es un **cambio de flujo**: según `docs/07-plan-maestro.md` (E4 y E11), requiere pasar otra vez por la revisión de usabilidad de E4 antes de darlo por aprobado. Hasta esa revisión, T5 no cuenta como aprobado y los contratos de la paleta (props `onSearchContacts` y `onMoveContactStage`, forma de `ContactSearchResult`) pueden cambiar.

Además, el cambio altera el comportamiento de la paleta ya aprobada: la búsqueda deja de filtrar con cmdk y los filtros de conversaciones y acciones pasan a ser manuales; aparece el grupo "Contactos" con búsqueda a partir de dos letras.

## Alcance implementado

| Área | Qué hay | Dónde |
|---|---|---|
| Pipeline | Etapas por organización con tipo (`kind`); máquina de transiciones por tipo; cambio auditado en contactos y proyectos | `core/src/domain.ts`, `core/src/crm/use-cases.ts` (`moveStage`) |
| Auditoría | `audit_log` con quién (`actor`), cuándo (`occurred_at`) y de-a (`before`/`after`), escrita en la misma transacción que el cambio | `DrizzleStageChangeRepository`, `MemoryStageChangeRepository` |
| Segmentos de bandeja | `contacts.segment` sigue a la etapa; `supplier` es manual y no cambia | `segmentForStageKind` |
| Segmentos guardados | Filtro JSON (etapa, etiquetas, segmento de bandeja, operador) con recuento que se recalcula tras cada cambio de datos y al listar | `saveSegment`, `recalculateSegments`, `listSegments` |
| Asignación | Operador responsable del contacto (`contacts.owner_membership_id`) | `assignContactOwner` |
| Etiquetas | Normalizadas (minúsculas, espacios colapsados), sin duplicados, máx. 20 por contacto y 40 caracteres | `setContactTags` |
| Notas | Notas internas por contacto, nunca entran al contexto de la IA | `addContactNote` |
| Proyectos | Ligados a contacto y etapa (`projects.contact_id`, `projects.stage_id`) | `createProject` |
| Búsqueda global | Contactos por nombre, teléfono, etiqueta y etapa; orden determinista; límite 1–50 (defecto 20) | `searchContacts`, `CrmContactRepository.search` |
| UI | Cmd+K: grupo "Contactos", mover etapa con etapas válidas habilitadas y motivo en las demás | `command-palette.tsx`, textos en `strings.ts` |
| API | `GET /api/crm/search`, `GET /api/crm/contacts/[id]` (ficha, notas, auditoría), `POST /api/crm/contacts/[id]/stage` | `apps/web/src/app/api/crm/**` |

### Máquina de transiciones (por tipo de etapa)

| Desde \ hacia | lead | quote | in_production | delivered | closed_won | closed_lost |
|---|---|---|---|---|---|---|
| sin etapa | ✔ | | | | | |
| lead | | ✔ | | | | ✔ |
| quote | ✔ | | ✔ | | | ✔ |
| in_production | | ✔ | | ✔ | | ✔ |
| delivered | | | ✔ | | ✔ | |
| closed_won | terminal | | | | | |
| closed_lost | ✔ | | | | | |

Misma etapa → `INVALID_TRANSITION`. Etapa inexistente o de otra organización → `NOT_FOUND`. Etapa esperada distinta de la actual → `CONCURRENT_UPDATE`.

### Decisiones

- **Transición por tipo y no por etapa concreta.** Cada organización nombra sus etapas, pero el tipo (`kind`) es fijo. Así la máquina es la misma para todas las organizaciones.
- **CAS y auditoría en una sola operación del repositorio** (`applyStageChange`). El `UPDATE ... WHERE stage_id IS NOT DISTINCT FROM esperada` y el `INSERT` en `audit_log` van en la misma transacción. Si el CAS falla, no se audita nada. La prueba de contrato lanza dos cambios simultáneos y comprueba que solo gana uno.
- **Segmentos recalculados de forma síncrona** tras el cambio. El recuento guardado es una caché: `listSegments` lo recalcula al leer, así que un fallo puntual no deja cifras viejas visibles.
- **Etiquetas: `contacts.tags` es la fuente de verdad** para filtros y búsqueda (índice GIN). `tags` y `contact_tags` se mantienen como catálogo normalizado en `setTags`.
- **Predicados duplicados a propósito.** `matchesSegmentFilter` y `scoreContactMatch` (core, en memoria) y las consultas SQL de `crm-repositories.ts` implementan las mismas reglas. La suite de contrato ejecuta los mismos casos en mock y en db para detectar divergencias.
- **Búsqueda: reglas de puntuación.** Nombre exacto (3); prefijo del nombre (2); nombre que contiene el texto, teléfono que contiene al menos 3 dígitos del texto, etiqueta exacta o nombre de etapa que contiene el texto (1). Orden: puntuación, nombre (orden de código) e id. El texto de búsqueda se normaliza igual que las etiquetas.
- **Acciones de la API con el operador de la demo.** No hay autenticación hasta E12; el operador es `DEMO_MEMBERSHIP_ID`.

## Migración

`packages/db/drizzle/0002_crm_pipeline_segmentos.sql`:

- Tabla nueva `segments` (filtro JSON, recuento, `computed_at`, único por organización y nombre).
- Columnas nuevas: `contacts.owner_membership_id`, `projects.contact_id`, `projects.stage_id` (con claves foráneas).
- Índices: `contacts (organization_id, stage_id)`, `contacts (organization_id, lower(display_name))`, GIN sobre `contacts.tags`, `tags (organization_id, name)` único, `contact_tags (tag_id)`, `notes (organization_id, contact_id, created_at)`, `audit_log (organization_id, entity_type, entity_id)`.
- RLS en `segments` (la migración 0001 no cubre tablas posteriores) y `GRANT` al rol `app_user`. La prueba de guardia de RLS sigue en verde.

## Medida de latencia de búsqueda (10.000 contactos)

Método (copiado de las pruebas `packages/mock/test/crm-search-volume.test.ts` y `packages/db/test/crm-search-volume.test.ts`):

1. Se siembran 10.000 contactos de una organización con 6 etapas, teléfonos únicos, etiquetas en ~1 de cada 7 contactos y nombres con acentos. Fuera del cronómetro.
2. Se ejecutan 400 búsquedas (8 textos en rotación: prefijo, apellido, número, teléfono de 3 dígitos, etiqueta, nombre con mayúscula acentuada, texto sin coincidencias, límite 20) con `performance.now()` alrededor de `searchContacts`.
3. Criterio: p95 < 200 ms. Se usa el método nearest-rank.
4. En db, la búsqueda pasa por `withTenant` (rol `app_user`, RLS activo). Las inserciones de siembra van por la conexión de servicio, sin cronometrar. Se hace un calentamiento de una búsqueda antes de medir.

Entorno: equipo local, Node 26, PGlite en memoria (wasm), sin carga concurrente de otras pruebas.

Resultados (ejecución aislada de cada prueba, sobre el commit de E11):

| Repositorios | Muestras | p50 | p95 | Criterio |
|---|---|---|---|---|
| Mock (memoria) | 400 | 3,2 ms | 4,4 ms | < 200 ms |
| Drizzle + PGlite con RLS | 400 | 17,2 ms | 25,3 ms | < 200 ms |

Con la suite completa ejecutándose en paralelo (carga de otros paquetes), el p95 del mock subió a unos 43 ms; sigue por debajo del criterio. Las cifras salen de la salida de consola de las pruebas (`[E11 volumen mock]` y `[E11 volumen db]`), que se muestra con `--silent=false`.

## Límites conocidos (no implementados en E11)

- La exportación CSV/JSON de F5 no se ha implementado.
- La búsqueda global no incluye conversaciones, proyectos ni catálogo (solo contactos). El texto de la paleta lo anuncia, pero la búsqueda real cubre contactos y conversaciones por nombre o vista previa.
- No hay UI para notas, etiquetas, asignación de contacto, segmentos ni creación de proyectos: solo casos de uso y API de lectura. La ficha de contacto muestra la etapa, como en E3.
- El modo `live` (PGlite) no tiene bandeja conectada; los repositorios CRM están probados en PGlite con RLS, no en Neon.
- `contacts.project_id` (de E5) y `projects.contact_id` coexisten sin sincronizarse; no se ha decidido cuál es la fuente de verdad del proyecto del contacto.
- La puntuación de búsqueda usa `lower()` de Postgres. Se probó con `ÓSCAR`/`Óscar` en PGlite; con otra configuración regional podrían aparecer diferencias en letras no ASCII fuera de esa prueba.
