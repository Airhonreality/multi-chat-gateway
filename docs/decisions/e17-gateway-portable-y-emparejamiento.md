# ADR-017: gateway portable (PC, VPS o Android) y emparejamiento por código de dispositivo

- **Estado:** propuesta (pendiente de implementación; el texto de decisión ya rige la documentación)
- **Fecha:** 2026-12-17
- **Decisor:** titular del proyecto (Airhon).
- **Documentos relacionados:** `docs/01-arquitectura.md` (sección 6, ADR-002, ADR-013), `docs/ux-review/rediseno-canales-simplificacion-2026-12-17.md`, `apps/web/src/app/canales/pairing-code.ts`, `apps/web/src/app/canales/actions.ts`.

## Contexto

Hoy el alta de WhatsApp (Baileys) exige que el operador copie en una terminal un comando con un código de emparejamiento de un solo uso (`env GATEWAY_PAIRING_CODE=… pnpm --filter gateway-baileys dev`). El código contiene la URL de la instancia, la organización, el id del gateway y un token secreto. Además, el arranque automático solo funciona si la app conoce la ruta del repositorio (`MCG_REPO_DIR`), es decir, si corre en la misma máquina. Ese flujo obliga a copiar secretos y a usar el modo de desarrollo (`pnpm dev`) para un usuario final.

La arquitectura exige un proceso de larga duración con sesión persistente (ADR-002) que la web no puede alojar. El proyecto es experimental y se acepta cualquier host capaz de mantenerlo encendido, incluido un dispositivo Android con Termux.

## Decisión

1. **El gateway es portable.** Corre en cualquier host que pueda mantener un proceso Node activo: el PC del operador, un VPS o un dispositivo Android con Termux. El código es el mismo en todos los casos. No hay restricción por tipo de host.
2. **El gateway se conecta hacia fuera.** Como en ADR-002, no expone puertos. Al arrancar, solicita a la web un código de dispositivo corto y lo muestra en su propia salida.
3. **El operador aprueba el código en la web.** Con su sesión de administrador, introduce el código en `/canales`. La web vincula ese gateway con la organización y le entrega la credencial por el propio canal saliente, cifrada. Ningún secreto se copia a mano.
4. **Se retira el comando de emparejamiento.** `buildPairingCommand` y `buildStartCommand` dejan de mostrarse en la UI del camino normal. El código de dispositivo sustituye al `GATEWAY_PAIRING_CODE`.
5. **El arranque es responsabilidad del host, no de la app.** El gateway se instala una vez como servicio (arranque con el sistema o con la sesión). La app no necesita `MCG_REPO_DIR` para conectar WhatsApp.

## Alternativas consideradas

| Alternativa | Por qué no se eligió |
|---|---|
| Mantener el comando con copy mejorado | Sigue exigiendo terminal y copiar un secreto. |
| Gateway alojado solo en VPS | Coste y operación central (ADR-013). Sigue siendo compatible con esta decisión como una de las hosts. |
| Restringir el gateway a PC o VPS por estabilidad de batería | Se descarta: el proyecto es experimental y el riesgo de Android se acepta explícitamente. |

## Consecuencias

- **Positivas:** un solo flujo de alta válido en cualquier host. Sin secretos en la terminal ni comandos de desarrollo para el usuario.
- **Negativas o costes:** hay que implementar el endpoint de código de dispositivo y la aprobación en la web. Falta definir el formato del código, su caducidad y el límite de intentos.
- **Riesgos abiertos:** en Android, la suspensión del sistema puede cortar el gateway. Se trata con configuración del host, fuera de esta decisión, y queda pendiente de la línea de trabajo de Termux.
- **Qué cambia en el código o en la operación:** `apps/web/src/app/canales/pairing-code.ts` y `actions.ts` (flujo de alta), `whatsapp-wizard.tsx` (UI), `apps/gateway-baileys` (cliente de emparejamiento por código). `MCG_REPO_DIR` pasa a ser opcional y solo afecta al lanzador de escritorio.

## Verificación

- No verificado: el flujo de dispositivo no está implementado todavía.
- Pendiente: pruebas de `pairing-code.test.ts` y de un flujo E2E "código mostrado → aprobado en la web → gateway en línea" en PC y en Termux.

## Historial

- 2026-12-17: propuesta, a partir de la decisión del titular de retirar las restricciones por tipo de host.
