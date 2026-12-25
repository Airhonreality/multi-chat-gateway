# Siguiente ronda: estabilidad y gaps abiertos

**ESTADO: PENDIENTE DE ARRANQUE.** Ninguna tarea de este documento está implementada todavía.
Se generó el 2026-12-23 a partir de la investigación externa en `research-wa-gateway/informes/`
(fuera del repo) y de la verificación contra código. Los datos personales de contactos no aparecen aquí.

Relación con otros documentos:
- Estado de la ronda de sincronización cerrada: `docs/notas-siguiente-ronda.md`.
- Registro de decisiones: `docs/decisiones-director.md` (D121 en adelante).
- Informe consolidado completo: `research-wa-gateway/informes/00-consolidado.md`.
- Estado real de medios: `research-wa-gateway/informes/01-estado-real-medios.md`.

Leyenda: **[V]** verificado en código o con herramienta · **[D]** deducido, falta confirmar · **[E]** externo, no aplicable sin revisión.

---

## A. Orden de ejecución propuesto (la siguiente ronda empieza aquí)

1. **Seguridad de dependencias.** Subir `@whiskeysockets/baileys` a `>= 7.2.2` (ideal 7.3.0) y fijar el rango. Motivo: GHSA-gr39-hf76-ppfv, crítico, envenenamiento del mapeo LID→número. [V] `pnpm-lock.yaml:4045` fija 7.1.1. Requiere aprobación del usuario antes de cambiar la librería central.
2. **Pruebas de proceso caído** para confirmar los dos P0 de outbox y comandos (ítems B1 y B2). Confirmar antes de corregir.
3. **Recuperar leases vencidos** en `claimPending`. [V] `packages/db/src/repositories.ts:617-619` solo toma `pending`/`retry`. Prueba de regresión con Postgres real.
4. **Reaper de comandos `delivered`**: pasar a `unknown` tras un plazo, nunca reenviar automáticamente. [V] `packages/db/src/gateway-repo.ts:311-318` sin reaper.
5. **Pacing y breaker de envíos**: jitter, tope diario, pausa del canal ante 403/429. [D] reutilizar `history/rate-guard.ts`.
6. **Identidad LID** (ver sección C).
7. **Medios** (ver sección D).
8. **Operación**: health live/ready, métricas, reintento sin depender del cron de 10 min, typing.
9. **MCP de solo lectura** (último, ver sección E).

---

## B. Gaps de estabilidad del gateway

| ID | Gap | Estado | Evidencia | Siguiente paso |
|---|---|---|---|---|
| B1 | Lease vencido nunca se recupera | [V] | `repositories.ts:617` | Incluir `claimed` con `claimed_until < now()` |
| B2 | Comandos atascados en `delivered` | [V] | `gateway-repo.ts:311` | Reaper a `unknown` |
| B3 | Sin pacing de envío (jitter, cupo, calentamiento) | [D] | `docs/03-mensajeria.md` §4.3 lo promete | Confirmar en código y diseñar |
| B4 | Sin breaker: 403/429 no pausa el canal | [D] | Informe C | Confirmar y diseñar |
| B5 | `outbox.kick` declarado, nadie lo emite | [V] | Búsqueda en `packages/db/src` | Emitirlo tras fallo para reintento en segundos |
| B6 | Typing no implementado (`supportsTyping: false`) | [V] | `channel-baileys-client/src/channel.ts` | Decidir si aporta valor; es baja prioridad |
| B7 | Sin `/api/health` ni métricas exportables | [D] | Informe C | Añadir live/ready y contadores |
| B8 | Pruebas de integración contra Postgres real | [V] | 116 pruebas de db se omiten sin Postgres | Ejecutarlas en CI con Postgres |

## C. Gaps de identidad LID e historial

| ID | Gap | Estado | Evidencia | Siguiente paso |
|---|---|---|---|---|
| C1 | `lid-mapping.update` no se escucha ni persiste | [D] | Informe A; búsqueda sin resultados en `apps/` y `packages/` | Escuchar y persistir pares en BD |
| C2 | `lidPnMappings` de `messaging-history.set` descartado | [D] | `apps/gateway-baileys/src/socket.ts:309-336` según informe A | Leer el bloque y copiar el mapeo |
| C3 | Reconexión sin tope (reintenta cada 30 s) | [V] en informe A | `scheduleReconnect` | Disyuntor: tope y reintento lento |
| C4 | Sin parada explícita en código 440 (`connectionReplaced`) | [D] | No localizado en `socket.ts` | Leer bloque completo y decidir |
| C5 | Orden de resolución: store antes que `remoteJidAlt` | [D] | `gateway.ts:123`, `:250` | Priorizar `remoteJidAlt`/`participantAlt` |
| C6 | Caché LID→PN sin TTL ni política para nulos | [D] | Informe A | TTL y no cachear nulos |
| C7 | Pins con LID (Baileys #3152) y decoder rc13 | Sin verificar | Informe A | Revisar tras subir Baileys |

## D. Medios (estado real verificado en `01-estado-real-medios.md`)

Resumen: **recepción, descarga, almacenamiento e historial de medios existen en código**. Pruebas con Baileys simulado. El envío saliente de medios no existe.

| ID | Gap | Estado | Evidencia | Siguiente paso |
|---|---|---|---|---|
| D1 | Envío saliente de medios | Pendiente | `channel-baileys-client/src/channel.ts:118-121` rechaza todo lo que no es texto; `supportsMedia: []` | Diseñar envío de medios antes de implementar; la UI no tiene adjuntos |
| D2 | Recepción en vivo sin verificación con medio nuevo | Parcial | `socket.ts:294-300` → `service.ts:761-769` | Prueba E2E con un teléfono real |
| D3 | Descarga real sin verificar (solo Baileys mockeado) | Parcial | `socket.ts:441`, timeout 300 s | Prueba con medio real en entorno controlado |
| D4 | Visualización sin prueba de componente | Parcial | `message-media.tsx` | Prueba de componente para imagen, audio, vídeo, documento |
| D5 | Anexo de medios del 17-12 sin cierre documentado | [V] | `plan-cierre-2026-12-17.md`; `backlog-director.md` lo sigue como prioridad absoluta | Registrar estado real y cifras de cierre |
| D6 | `mediaUnavailable` subió de 50 a 92 sin causa revisada | [V] | `notas-siguiente-ronda.md:53` | Hipótesis no medida: medios de más de 30 días que el teléfono no reenvía. Medir |
| D7 | Nombre de estado inconsistente: `pendiente_reenvio` (D51) vs `pidiendo_reenvio` (código y `diseno-pipeline.md`) | [V] | Búsqueda de nombres | Unificar en código y documentos |
| D8 | Dos identificadores "D1" distintos (Postgres en `plan-cierre` y medios en `estrategia-y-prompt-director-v4.md:128`) | [V] | Búsqueda | Renombrar una de las dos referencias para evitar confusión |
| D9 | Pedir reenvío al teléfono (D1 de medios): sin prueba con teléfono real | Parcial | 17 pruebas con red simulada | Prueba en vivo controlada |

## E. Capacidades y MCP (no urgente)

| ID | Tema | Estado | Siguiente paso |
|---|---|---|---|
| E1 | Servidor MCP de solo lectura (`packages/mcp-server`) | Pendiente | Diseñar: 4 herramientas, rol VIEWER, límites, texto no confiable. Modelo: OpenWA |
| E2 | Declarar capacidades por motor y error en lo no soportado | Pendiente | Diseñar antes de tocar el núcleo |
| E3 | Auditoría de dependencias en CI que falle con GHSA críticos | Pendiente | Añadir al pipeline |
| E4 | Uso de botones (7.2.4 elimina `buttonsMessage`) | [V] sin referencias | Verificar tras subir Baileys |
| E5 | Puerto `EngineAdapter` con implementación falsa para CI | Pendiente | Diseñar |

## F. Descartado por ahora

- **Segundo motor (whatsapp-web.js) activo para el mismo número.** No soportado; sin fuentes de comportamiento real. Ver informe B.
- **Failover automático por número entre motores.** Las sesiones no se transfieren; requiere re-vincular por QR.
- **Usar OpenWA, MultiWA o wa-gateway como base.** Stack distinto; sirven como referencia de patrones, no como código a integrar.

## G. Lo no verificado (no tomar como hecho)

- Comportamiento real de dos librerías con el mismo número.
- Brecha de julio 2026 en whatsapp-web.js (solo la afirma OpenWA).
- Cifras de RAM de motores (las da OpenWA; no medidas).
- Calentamiento de número y tasas de baneo: vienen de blogs; no usar como umbrales.
- Límites oficiales de Meta: aplican solo a la API oficial, no a Baileys.
- Diffs de PR de terceros: leídos solo por resúmenes.
- Ningún cambio probado en vivo con WhatsApp real.
