# Agency Core — Documentación técnica base

Fuente de verdad para la implementación. Reemplaza al documento de brief (`plan_multi_chat_gateway.md`) en lo técnico; ese brief queda como referencia de producto.

## Índice

| Doc | Contenido |
|---|---|
| [01-arquitectura.md](01-arquitectura.md) | Capas, puertos, estructura de monorepo, stack por subsistema, ADRs |
| [02-datos.md](02-datos.md) | Modelo de datos, invariantes, índices, multi-tenancy, cifrado |
| [03-mensajeria.md](03-mensajeria.md) | Ingesta, idempotencia, outbox, máquinas de estado, realtime, adaptadores de canal |
| [04-ia-y-fuentes.md](04-ia-y-fuentes.md) | Pipeline multi-agente, validación con grounding, políticas de aprobación, fuentes de datos y catálogo |
| [05-plan-implementacion.md](05-plan-implementacion.md) | Paquetes de trabajo ordenados por dependencias, criterios de salida, decisiones tomadas |
| [06-instalacion-y-secretos.md](06-instalacion-y-secretos.md) | Modelo open source de despliegue por cliente, niveles de configuración, asistente `/setup`, gestión de secretos, gateway local o VPS |
| [07-plan-maestro.md](07-plan-maestro.md) | Plan de ejecución: entornos (mock, local, staging, producción), instalación del stack, etapas E0 a E12 con puertas de aprobación, gate de usabilidad, prueba opcional con Baileys |

## Principios rectores

0. **Una instancia por cliente.** El repositorio es open source. Cada cliente despliega su propio fork con su Vercel, su Neon y su gateway. No hay base de datos ni servicio central compartido.
1. **Mejor herramienta por subsistema, sin versiones intermedias.** No se construyen prototipos descartables. Cada subsistema se implementa con su solución final.
2. **Contratos antes que código.** Todo dato que cruza una frontera (HTTP, cola, base de datos, adaptador de canal, salida de LLM, conector de fuente) tiene un esquema Zod versionado.
3. **El núcleo no conoce canales ni proveedores.** WhatsApp (Cloud API o gateway Baileys), Instagram, o cualquier canal futuro son adaptadores de un puerto común.
4. **Entrega al menos una vez, efecto exactamente una vez.** Toda escritura externa pasa por un outbox transaccional con clave de idempotencia. Nunca se reenvía a ciegas un mensaje cuyo resultado es desconocido.
5. **La base de datos es la fuente de verdad.** El realtime solo transporta notificaciones posteriores al commit; el cliente reconcilia con la base por secuencia.
6. **El LLM propone, el sistema dispone.** Ningún precio, compromiso o cambio de estado sale del modelo sin validación determinística contra datos de fuente.
7. **`organization_id` en todas las filas.** Permite que una instancia gestione varias marcas. La separación entre clientes la da el despliegue, no la base; RLS es defensa en profundidad.
8. **Observabilidad como requisito.** Cada decisión de la IA, cada intento de envío y cada sincronización deja registro auditable.
9. **Cero secretos en el repositorio.** Nivel 0 (arranque) en variables de entorno; nivel 1 (operación) cifrado en base y gestionado desde la UI; ver doc 06.

## Glosario

- **Canal:** medio de mensajería externo (WhatsApp, Instagram). Una organización puede tener varios canales y varias cuentas por canal.
- **Adaptador:** implementación concreta de `ChannelPort` para un proveedor (`cloud-api`, `instagram-graph`, `baileys-gateway`).
- **Automode:** estado por conversación que indica si la IA puede enviar mensajes (`AI_ON`) o si lo gestiona un humano (`HUMAN`).
- **Outbox:** tabla en la misma transacción que el cambio de negocio, donde se registran los efectos externos pendientes.
- **Fuente de datos:** origen externo de catálogo, precios o documentos (hoja de cálculo, base de datos, API, archivo).
- **Instancia:** despliegue completo de la aplicación de un cliente (Vercel + Neon + Inngest + Ably + gateway).
- **Nivel 0 / 1 / 2 de configuración:** arranque (variables de entorno), operación (secretos cifrados desde la UI), opcional. Ver doc 06.
- **Gateway:** proceso que mantiene la sesión de WhatsApp no oficial (Baileys). Corre en la máquina local o en un VPS del cliente.
