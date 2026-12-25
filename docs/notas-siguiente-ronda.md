# Notas para la siguiente ronda (cierre del 2026-12-22)

Estado al cierre de la ronda de sincronización de WhatsApp. Este documento sustituye a los
handoffs archivados en `docs/archivo/`. El registro completo de decisiones está en
`docs/decisiones-director.md` (D121 en adelante). Los datos personales de contactos se han
omitido a propósito.

> **Siguiente ronda de estabilidad (2026-12-23):** el orden de trabajo y los gaps abiertos
> (estabilidad, identidad LID, medios, MCP) están en `docs/ronda-estabilidad-siguiente.md`.
> Estado: pendiente de arranque. Empezar por la sección A de ese documento.

## 1. Objetivo recortado: estado real

No está cumplido del todo. Se da por cerrado el bloque verificable y quedan criterios abiertos.

| Criterio | Estado | Evidencia |
| --- | --- | --- |
| R1 sin duplicados | Cumple en la copia medida | 0 duplicados por canal e identificador de WhatsApp (D156) |
| R2 cronología | Cumple en la copia medida | 0 inversiones en 504 chats. Excepción: los chats de solo avisos de sistema no tienen última fecha (H1, D156) |
| R3 orden de la bandeja | **No cumple** | Posición 7 de 20, conjunto 16 de 20 (D164). Diferencias de datos, no de orden |
| R4 recuperación en 5 min tras cortes de 15 min y 2 h | **No ejecutado** | Necesita el stack de B estable |
| R5 huecos con motivo | Implementado y fusionado; no comprobado con datos reales | Pruebas del gateway en verde; sin medida en vivo |
| R6 escrituras solo por la pipeline | Corregido y fusionado | Dos escrituras directas y tres funciones fuera del núcleo eliminadas |
| R7 48 h sin caídas no planeadas | En curso | Vence a las 03:22 del 23-12 si no hay caídas no planeadas (D152, D166) |

**Decisión pendiente del usuario (D165)**: si los chats con historial incompleto cuentan aparte
en R3, como propone la misión. Mientras no se confirme, R3 no está cerrado.

## 2. Qué se ha corregido en esta ronda (todo fusionado en `feat/motor-agentes-mcp`)

- **Interfaz**: la línea de sincronización deriva del estado real de la importación; el error solo aparece con motivo.
- **Instalador**: rutas en una sola fuente (`rutas.sh`); desinstalar un perfil no toca el uso diario ni otro perfil. Pruebas del instalador en verde.
- **Higiene del repo**: lockfile regenerado, `next-env.d.ts` fuera de git, `DB_DRIVER` obligatorio fuera de pruebas.
- **Gateway**: reintentos con espera creciente de 1 a 60 s; el progreso idéntico no se reenvía.
- **Historial**: entrega ascendente por chat, reordenación en bloque (pico de heap de 1.908 MB a 624 MB en carga sintética).
- **R5**: huecos detectados con la hora de actividad de WhatsApp y marcados con motivo.
- **R6**: escrituras de estados de chat por un caso de uso.
- **Pausa de historial**: ya no frena el tiempo real (la causa de los mensajes que no llegaban desde las 16:41).
- **Estados de chat**: los estados con `@lid` se envían con su número; los diferidos sobreviven a un reinicio; la web nueva no falla por método ausente.
- **Fijados**: resincronización del estado de la app al conectar (`resyncAppState`, colección `regular_low`).
- **Orden de la bandeja**: usa la hora de actividad de WhatsApp cuando existe (`wa_conversation_timestamp`), y el último mensaje si no.
- **Arranque de la web en vivo**: se niega a arrancar con una ruta relativa de base, en lugar de abrir una base vacía en silencio.

## 3. Verificado en vivo (cuenta A)

- Gateway conectado sin QR tras el reinicio, con la importación reanudada.
- Mensajes atascados entre 16:41 y 19:30 ya en la base; el último mensaje de WhatsApp también es de 19:30.
- Fijado de un contacto aplicado y primero, igual que en WhatsApp.
- Web entre 340 y 600 MB con la importación reanudada (sin subir de 1,5 GB).
- Sin errores de firma (`SIGNATURE_MISMATCH`) ni 503 de estados de chat tras los reinicios.

## 4. Pendientes para la siguiente ronda (notas, no bloqueantes)

**Datos y sincronización**
- Mensajes de chats entre el 11 y el 18 de diciembre que no están en la base (la base se reconstruyó el 19). WhatsApp no los vuelve a entregar; decidir si se aceptan como hueco permanente.
- Chats de la base que no aparecen en las primeras 20 filas de WhatsApp (diferencia de posición que hay que explicar caso por caso).
- `mediaUnavailable` de la importación de A subió de 50 a 92 durante la reanudación. Sin causa revisada.
- Fijados: el estado de chat diferido en memoria se pierde al reiniciar el gateway y no tiene tope de tamaño (revisar).

**Rendimiento y código**
- El índice `conversations_org_last_message_idx` no cubre la nueva clave de orden de la bandeja. Medir antes de optimizar.
- La vista de progreso del historial comparte la constante de orden de la bandeja: separar si hace falta.
- `apps/web/src/lib/history/replay/c1-replay.ts` siembra la base de replay: revisar si se usa fuera de pruebas.
- `copia-seguridad.sh` y `cuentas.sh` (instalador) siguen con su propia fórmula de ruta de base y no entienden perfiles.
- Pruebas con PostgreSQL real (`*.pg.test.ts`) no ejecutadas por falta de `PG_REQUIRED`.

**Validación pendiente**
- **Stack de B**: actualizar a la versión actual, resolver la memoria de su web (corregida en código, validada solo en carga sintética y en A), completar la importación y ejecutar R4 con tráfico natural (el teléfono de B tiene actividad constante). Sin mensajes automáticos desde la cuenta principal A.
- **R5 con datos reales**: comprobar que los huecos detectados coinciden con lo que WhatsApp muestra.
- **Etapa 3**: el usuario prueba el icono «MultiChat Gateway (prueba limpia)» desde el escritorio.

**Humano / despliegue**
- `DB_DRIVER` debe definirse en producción antes de desplegar (el arranque se detiene si falta). En local `apps/web/.env.local` ya tiene `pglite`; la copia anterior está en `~/.cache/mcg-work/backups`, fuera del repo.
- Decidir la política de R7 para reinicios planeados (D152) si cambia la definición.

## 5. Cómo probar hoy

- Lanzador: `scripts/launcher/multichatgateway.sh`; icono de perfil limpio en el escritorio.
- Pruebas: `pnpm -r test` por paquete con `--maxWorkers=1` (la RAM del equipo es limitada). Instalador: `scripts/launcher/pruebas-instalador.sh`.
- Estado de la importación del gateway: `GET /api/gateway/history/status` con el token de control (no se publica aquí).

## 6. Reglas que se mantienen

- No quitar controles de seguridad (firma, token de control, autenticación).
- Temporales en `~/.cache/mcg-work/`, nunca en `/tmp`.
- Medidas sobre copias de la base, nunca con un segundo proceso sobre la base viva.
- Reinicios planeados y registrados; los no planeados reinician el reloj de R7.
