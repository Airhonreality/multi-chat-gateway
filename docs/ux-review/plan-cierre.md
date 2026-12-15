# Plan de cierre: pendientes del plan maestro de usabilidad

**Entrada:** `docs/ux-review/plan-maestro-usabilidad.md` (sección 7, registro de ejecución) y los informes de las fases 1 a 5.
**Aprobación:** el propietario aprueba las tres recomendaciones de producto y pide ejecutar todo sin detenerse.

## Decisiones aprobadas

| ID | Decisión | Implementación |
|---|---|---|
| D-17 | **Vinculación de WhatsApp sin terminal en el repo.** El lanzador pasa la ruta del repo a la app mediante una variable de entorno. El comando de vinculación incluye la ruta absoluta (`cd <ruta> && pnpm …`). Si la variable no existe (despliegue sin lanzador), se mantiene el comando actual. | W1 |
| D-02 | **Alta de operadores sin correo.** Solo el propietario invita desde Ajustes. La app muestra una contraseña temporal una sola vez. El operador la cambia en su primer inicio de sesión. El propietario restablece la contraseña de un operador desde la misma pantalla. Un operador tiene un único rol. | W2 |
| D-15 | **Envío manual con la IA activa.** Al enviar, la conversación pasa a modo humano automáticamente, y el aviso de CG-14 muestra "Pasamos la conversación a modo humano. Deshacer". | W3 |

## Pendientes encontrados durante la ejecución

| ID | Pendiente | Origen | Paquete |
|---|---|---|---|
| P-01 | CG-16 se cierra con D-17: el comando de reanudación solo aparece si puede funcionar en ese equipo. | Informe WS-C | W1 |
| P-02 | CG-33: comprobar que el paso de instalación con `SETUP_TOKEN` no pide al novato una variable que el lanzador nunca genera. | Diagnóstico | W1 |
| P-03 | CG-03 completo: la cabecera refleja el estado real del canal de WhatsApp, no solo la lectura bandeja↔servidor. Requiere un campo de estado de canal en la vista de la bandeja. | Informe WS-A | W4 |
| P-04 | CG-04: el estado vacío de la bandeja ofrece "Conectar WhatsApp" solo cuando no hay ningún canal; con canal, el texto es otro. | Informe WS-A | W4 |
| P-05 | CG-07: el precio del catálogo no aparece en la conversación (T1 exige responder con el precio). Mostrar el precio del producto citado o un enlace al catálogo desde el panel de contexto. | Informe WS-E / diagnóstico | W4 |
| P-06 | CG-02: flujo de invitación, contraseña temporal, cambio obligatorio y restablecimiento (ver D-02). | Diagnóstico | W2 |
| P-07 | CG-15: envío manual con IA activa (ver D-15). | Informe WS-B | W3 |
| P-08 | Suite live: las 22 fallas de la primera pasada eran una precondición (instancia sin instalar en la base de pruebas). El helper debe dejar la instalación completada antes de los specs live, y el examen QA debe documentarlo. | Informe integración | W5 |
| P-09 | Base temporal `agency_ux_e2e` en el Postgres de desarrollo: borrarla al terminar. | Integración | W5 |
| P-10 | Ejecución live completa (la anterior se interrumpió con exit 137). | Integración | W5 |
| P-11 | M-07: script que detecta claves de `strings.ts` sin uso. Métrica pendiente. | Diagnóstico | W5 |
| P-12 | M-14: el informe de T0 solo se mide en live (en mock `alcanzado: false`). Documentarlo en el examen, no bloquea. | Informe WS-G/fase 5 | W5 |
| P-13 | Registro del plan maestro (sección 7) con el estado real de cada fase. | Integración | W5 |
| P-14 | CG-20: "Cerrar sesión" sin confirmación. Decisión tomada: sin confirmación (se puede volver a entrar). | Informe WS-D | W5 (documentar) |

## Paquetes

- **W1 Lanzador y vinculación:** D-17, P-01, P-02. Archivos: `scripts/launcher/*`, `apps/web/src/app/canales/pairing-code.ts`, `whatsapp-wizard.tsx`, `apps/web/src/app/setup/*` (solo flujo del token).
- **W2 Usuarios y contraseñas:** D-02, P-06. Archivos: `packages/db` (repositorio de instancia y usuarios), `packages/core` (caso de uso de invitación), `apps/web/src/app/ajustes/*` (sección de personas), `apps/web/src/app/acceso/*` (cambio obligatorio), `apps/web/src/lib/auth/*` (solo lo necesario).
- **W3 Mensajería:** D-15, P-07. Archivos: `packages/core/src/use-cases/messaging.ts`, rutas de envío de `apps/web/src/app/api/inbox/*`, `apps/web/src/components/inbox/conversation-view.tsx` (zona del composer y aviso), `automode-notice.ts`.
- **W4 Bandeja y estado real:** P-03, P-04, P-05. Archivos: `apps/web/src/lib/inbox-view.ts`, `apps/web/src/app/inbox/*`, `apps/web/src/components/inbox/three-column-inbox.tsx` (cabecera y estado vacío), `context-panel.tsx`.
- **W5 Cierre y verificación:** P-08 a P-14. Se ejecuta después de W1 a W4.

## Orden

1. W1, W2, W3 y W4 en paralelo. Son disjuntos salvo `three-column-inbox.tsx` (W4) y `conversation-view.tsx` (W3, solo composer): cada uno edita solo su región con Edit.
2. Integración: typecheck, lint, unit y E2E mock.
3. W5: base live preparada, suite live completa, borrado de la base temporal, documentación y registro.
4. Revisión final de cada informe. Se itera hasta que los criterios del plan maestro se cumplan o quede una excepción documentada.

## Reglas

- Sin commits.
- E2E solo lo ejecuta el integrador, con `E2E_PORT_OFFSET=100`. Ningún agente arranca Playwright ni servidores.
- Textos nuevos en `strings.ts` con Edit, en tuteo, sin jerga (M-01).
- Cada cambio de comportamiento lleva test unitario cuando la lógica es pura.

## Registro de cierre (verificado)

| Verificación | Resultado |
|---|---|
| apps/web typecheck / lint | exit 0 / exit 0 |
| apps/web unit | 26 ficheros, 167 tests |
| apps/web check:strings (M-07) | 0 claves sin uso |
| packages/core | 484 tests pasan |
| packages/db | 204 pasan, 93 omitidos (requieren Postgres); el test de p95 de búsqueda (E11, 200 ms) pasa aislado y falla a veces con carga alta de la máquina |
| E2E live (base nueva, instalación por helper P-08) | 298 pasan, 0 fallan, 1 omitido |

### Decisiones aplicadas
- D-17 (vinculación sin terminal), D-02 (alta de operadores con contraseña temporal), D-15 (envío con IA activa pasa a modo humano).
- Registro público por HTTP cerrado (`/api/auth/sign-up` responde 404 en live). El alta de pruebas sigue por la API directa.
- Búsqueda rápida de catálogo en el panel de contexto como respuesta a P-05 (el precio sin vínculo conversación-producto).
- Borrado de 61 claves de `strings.ts` sin uso, incluidas `catalog.new`, `contacts.new` y `projects.new` (recuperables desde git).

### Residuales abiertos
- El modelo no vincula conversación con producto: no se muestra el precio del producto citado, solo se busca en el catálogo.
- La migración 0010 se escribió a mano; `drizzle-kit generate` mostrará el desajuste de enums ya existente en el snapshot 0009.
- El operador invitado no deja auditoría; restablecer la contraseña revoca sus sesiones, pero el cambio pendiente no revoca otras sesiones previas.
- `packages/db/src/transactions.ts` quedó alineado, pero solo lo usan tests de db; la app usa core.
- Verificación no automatizable en este entorno: WhatsApp real (CAN-07), lector de pantalla (A11Y-07), atajos uno a uno (BAN-05), y revisión visual en móvil fuera de E2E.
- Los nombres de variables (`INNGEST_*`, `ABLY_*`) siguen apareciendo como código en la lista de incidencias de `/setup`.
