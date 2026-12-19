# Decisiones de arquitectura (índice)

Índice de las decisiones registradas en este directorio. Para una decisión nueva, copiar
[`adr-plantilla.md`](adr-plantilla.md) y añadir una fila aquí. El estado vigente de cada decisión está
en su propio documento; esta tabla no lo duplica.

| Documento | Tema |
|---|---|
| [e1-capas-dependency-cruiser.md](e1-capas-dependency-cruiser.md) | Reglas de capas con dependency-cruiser y excepciones |
| [e2-escenarios-mock.md](e2-escenarios-mock.md) | Escenarios del modo mock, casos de uso y suite de contrato |
| [e3-interfaz-mock.md](e3-interfaz-mock.md) | Interfaz sobre mock: decisiones y límites |
| [e5-base-de-datos.md](e5-base-de-datos.md) | Base de datos real: PGlite, RLS y contrato de repositorios |
| [e6-jobs-realtime.md](e6-jobs-realtime.md) | Jobs con reintentos y realtime con recuperación por `seq` |
| [e7-cloud-api.md](e7-cloud-api.md) | Adaptador de WhatsApp Cloud API |
| [e9-motor-ia.md](e9-motor-ia.md) | Motor de IA con LLM simulado |
| [e10-fuentes.md](../archivo/e10-fuentes.md) | Fuentes de datos, catálogo, precios y cotizaciones (fuera del alcance actual, ver e13-alcance.md) |
| [e11-crm.md](../archivo/e11-crm.md) | CRM comercial (fuera del alcance actual, ver e13-alcance.md) |
| [e12-endurecimiento.md](e12-endurecimiento.md) | Instalación de instancia y endurecimiento sin cuentas |
| [e12-seguridad.md](e12-seguridad.md) | Cierre de hallazgos de seguridad y autenticación |
| [e12-setup.md](e12-setup.md) | Asistente `/setup`, `pnpm setup:instance` y CI con E2E y gitleaks |
| [e13-alcance.md](e13-alcance.md) | Alcance del producto v2: mensajería e IA |
| [e13-calidad.md](e13-calidad.md) | Calidad y operación: CI con Postgres, logs con correlación, Sentry opcional, gitleaks y rotación de clave |
| [e17-gateway-portable-y-emparejamiento.md](e17-gateway-portable-y-emparejamiento.md) | Gateway portable (PC, VPS o Android) y alta por código de dispositivo |

Otros documentos de este directorio (no son decisiones):

- [estado.md](estado.md): estado del proyecto en modo local.
- [inconsistencias.md](inconsistencias.md): discrepancias entre documentos pendientes de corregir.
- [adr-plantilla.md](adr-plantilla.md): plantilla para decisiones nuevas.
