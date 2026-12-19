# E10: fuentes de datos, catálogo, precios y cotizaciones congeladas

Estado: aceptada (puerta de E10 en modo mock, con fixtures). Ámbito: `packages/core/src/sources`, `packages/core/src/pricing`, `packages/core/src/quotes`, `packages/sources` (nuevo), `packages/mock/src/sources.ts`, `apps/web/src/lib/inngest/functions.ts` (solo `source-sync`).

## 1. Decisión de capas

| Pieza | Dónde | Por qué |
|---|---|---|
| Puertos, motor `runSourceSync`, mapeo, vista previa, búsqueda estructurada, precios, emisión de cotizaciones | `packages/core/src/{sources,pricing,quotes}` | Lógica pura y puertos. Core no importa adaptadores (`core-no-importa-adaptadores`). |
| Conectores (CSV/JSON de archivo, API REST), índice vectorial con embeddings simulados | `packages/sources` (nuevo) | Son adaptadores con E/S (fetch, archivos). Core solo conoce `SourceConnector`, que extiende `DataSourcePort`. Depende de `@agency/core`. |
| Almacén en memoria, catálogo de sincronización, runtime por contenedor | `packages/mock/src/sources.ts` | Cableado del modo mock. Recibe el contenedor por forma (`SourceHost`), no por importación, para no crear un ciclo con `container.ts`. |

Ninguna regla de `.dependency-cruiser.cjs` cambia. `pnpm depcruise` pasa sin excepciones nuevas.

## 2. Contrato del conector

- `DataSourcePort` (puerto existente) no cambia. Los conectores lo implementan y además exponen `pull(config, cursor)` tipado como `SourceConnector`.
- `cursor === null` significa pasada completa. Un cursor `incremental` filtra por `filterFrom` (marca `sourceUpdatedAt`).
- El conector emite `row`, `row_error` (fila inválida, no lanza), `skip` (incremental, con el registro bruto) y `batch` (posición confirmada). Lanzar `SourceConnectorError` es fallo fatal de la pasada; `retryable` indica si reanudar puede funcionar.
- Fuentes de fixture: `csv_upload` con `format: csv | json` (`FileCatalogConnector`) y `rest_api` (`RestApiConnector`, paginación por `next_cursor`, filtro `updated_since`, Bearer por referencia de secreto).

## 3. Motor source-sync

- Cada fila: se reclama el identificador externo en la pasada (detecta duplicados, incluso frente a filas omitidas), se transforma y valida con el mapeo, y solo se escribe si la huella de contenido (`stableHash`) cambió.
- Una fila inválida registra su código y su número de fila y la pasada continúa. La sincronización termina en `partial`.
- Una pasada completa marca como `discontinued` los ítems no reclamados. Nunca borra.
- El cursor se guarda en cada lote confirmado. Un fallo fatal deja la fuente en `error` y la siguiente ejecución reanuda desde el último lote.
- Resumen (`SyncSummary`): `ok` (escritas), `invalid`, `omitted` (sin cambios o no modificadas), `discontinued`, `errors` (acotado a 50 con `errorsTruncated`).
- `source-sync` en Inngest llama a `runMockSourceSync`. El stub `sourceSyncJob` de `packages/mock/src/jobs.ts` queda sin uso desde web; se conserva porque `packages/mock/test/jobs.test.ts` lo prueba. Retirarlo es pendiente de E6/E11.

## 4. Dinero y precios

- Importes en unidades menores (`bigint`). Ninguna operación de dinero usa flotantes.
- Parseo de texto: separador de miles en grupos de tres; `1.200` = 1200, `1.200,50` = 120050. Un separador único seguido de exactamente tres dígitos se lee como miles; `0,500` se lee como 500 (ambigüedad documentada y probada). Decimales sobrantes distintos de cero son error (`PRECISION_LOSS`).
- Monedas admitidas con exponente ISO 4217 (`CURRENCY_EXPONENTS`). Ampliar la lista es un cambio consciente.
- Descuento de volumen por tramos; descuento manual por línea acotado por `maxDiscountBp`; la línea aplica el mayor de los dos (no se acumulan). Redondeo mitad hacia arriba.
- Impuesto sobre el subtotal neto. La política de referencia (IVA 21 %, tramos 10/50) es de ejemplo y no verificada.

## 5. Búsqueda

- **Estructurada** (`searchStructured`): texto con todos los términos (sin acentos ni mayúsculas), categoría, unidad, moneda, rango de precio en unidades menores, atributos y estado. Orden: puntuación, nombre, id. Pura y determinista. Filtros validados con Zod.
- **Vectorial** (puerto `VectorIndexPort`, implementación `HashingVectorIndex`): embeddings simulados por hash de tokens (peso 1) y trigramas (peso 0,5), 256 dimensiones, índice invertido. Determinista. **No es un modelo de embeddings**: no hay sinónimos ni semántica.

## 6. Cotizaciones con líneas congeladas

- `issueQuote` (`packages/core/src/quotes/issue.ts`) copia SKU, nombre, descripción, unidad, precio unitario, descuento e importe de línea en el momento de emitir. El repositorio guarda la copia.
- Prueba de la puerta: `packages/core/test/quotes-issue.test.ts` y `packages/mock/test/sources.test.ts`. Un cambio de precio por sincronización de fuente no altera la cotización emitida, aunque el catálogo sí cambie.
- `issueQuote` deja la cotización en `draft`. El envío sigue requiriendo aprobación (doc 04, 6.8); no se implementa aquí.
- `createQuote` de E2 (`use-cases/quotes.ts`) se conserva sin cambios. No copia descripción ni aplica descuentos. Retirarlo es pendiente.

## 7. Pruebas

| Tipo | Archivo | Pruebas |
|---|---|---|
| Dinero y mapeo (tabla) | `packages/core/test/sources-mapping.test.ts` | 46 |
| Motor (sincronía, filas inválidas, reanudación, incremental, duplicados) | `packages/core/test/sources-sync.test.ts` | 13 |
| Búsqueda estructurada | `packages/core/test/sources-search.test.ts` | 9 |
| Precios (tabla de casos y política) | `packages/core/test/pricing.test.ts` | 58 |
| Cotizaciones congeladas | `packages/core/test/quotes-issue.test.ts` | 5 |
| CSV, conectores de archivo y REST, vectorial | `packages/sources/test/*.test.ts` | 32 |
| Integración con fixtures y cotización congelada | `packages/mock/test/sources.test.ts` | 11 |

## 8. Desviaciones del plan

| Plan | Lo implementado | Motivo |
|---|---|---|
| Conector JSON como kind propio | JSON es formato de `csv_upload` (`format: json`) | El enum `data_source_kind` de la base no tiene kind de JSON; añadirlo toca `packages/db`, que es de E11. |
| Índice vectorial con proveedor | Embeddings simulados por hash | Sin red ni cuentas (restricción de la etapa). |
| Sincronización de la base real | Almacén en memoria y catálogo sobre el repositorio mock | El adaptador de base de datos es E11. |

## 9. Pendiente para E11 (base de datos)

- Persistir las reclamaciones de la pasada (`(data_source_id, pass_id, external_id) -> row_number`), necesarias para detectar duplicados y para descatalogar. Una tabla o columna nueva en `packages/db`.
- Implementar `SourceStore` sobre `data_sources` y `data_source_syncs`, y `SourceCatalogPort` sobre `catalog_items` con el índice `(data_source_id, external_id)`, que la restricción única ya cubre.
- Implementar `VectorIndexPort` sobre `catalog_items.embedding` (HNSW) cuando haya proveedor de embeddings.
- `quote_lines` congeladas: `FrozenQuoteLine` añade `description` y `discountMinor` al JSON de `quotes.lines`.

## 10. Verificación

Ver el informe del commit. Comandos: `pnpm --filter @agency/core test`, `pnpm --filter @agency/sources test`, `pnpm --filter @agency/mock test`, `pnpm --filter web test`, `pnpm typecheck`, `pnpm lint`, `pnpm depcruise`.

## 11. Lo no verificado

- **Fuentes reales.** Ningún conector habla con un sistema real. Postgres de solo lectura, Google Sheets y webhook push no tienen conector. La API REST se prueba solo con el simulador. La autenticación OAuth2 no existe; solo Bearer por referencia de secreto.
- **Embeddings reales.** La búsqueda vectorial no captura semántica ni sinónimos. Su calidad con datos reales no se ha medido.
- **Rendimiento con volumen.** Las pruebas usan decenas de filas. La búsqueda y la sincronización no se han medido con miles de ítems.
- **Ejecución en Inngest.** `source-sync` llama al caso de uso en código, pero el CLI de Inngest no se ha ejecutado (ver e6).
- **Frecuencia programada.** `sync_schedule` y `next_sync_at` no se usan todavía; la sincronización es manual o por evento `source.sync`.
- **Documentos y fragmentos.** `document_upload`, `document_chunks` y `docs_search` no entran en E10.
