# Plan de mejora UX — Sincronización sin pasos manuales y sistema de diseño

**Origen:** auditoría de UX (ver conversación del 2026-12-02).
**Objetivo:** el operador abre la app y sincroniza sus fuentes de mensajes en pocos clics, sin procesos manuales largos. La interfaz sigue un sistema de diseño coherente.

## Decisiones tomadas

- **D1 — Dónde corre el gateway Baileys.** Se mantiene en la máquina local (modelo actual, sesión de WhatsApp en el equipo del operador). La web genera **un solo comando** con el token de emparejamiento ya incluido; el operador no edita variables de entorno ni copia secretos. Reversible: si más adelante se decide alojarlo, la UI de la Fase 1 se reutiliza.
- **D2 — Voz de la interfaz.** Tuteo (**tú**) en todo el producto.
- **D3 — Copy centralizado.** Todo texto visible sale de `apps/web/src/lib/strings.ts`.
- **D4 — Color solo por tokens.** Prohibidos colores de paleta directa (`bg-amber-*`, `text-green-*`, etc.) en componentes de aplicación.

## Fase 0 — Higiene y consistencia (sin cambios de arquitectura)

| ID | Tarea | Criterio de aceptación |
|----|-------|------------------------|
| 0.1 | Ocultar o marcar "Próximamente" los botones sin acción (`Desconectar`, `Comprobar salud`, `Crear` Cloud API, buscador y "Nueva fuente" de Fuentes). | Ningún botón visible sin `onClick`, `action` o enlace funcional. |
| 0.2 | Corregir el encabezado: el avatar abre el menú de cuenta con nombre real; eliminar el segundo `UserMenu` y el "En línea" fijo. | Un solo control de cuenta; muestra datos de la sesión. |
| 0.3 | Un solo `<nav>` principal por viewport (lateral en escritorio, Sheet en móvil, sin duplicar landmarks). | Un único `aria-label="Navegación principal"` visible a la vez. |
| 0.4 | Unificar voz a tú en todo el copy (`canales`, `forms`, `sources`, setup). | Búsqueda de "usted/Escanee/Escánelo/Crea el" sin resultados. |
| 0.5 | Mover el copy hardcodeado de `canales/*` y `sources/page.tsx` a `strings.ts`. | Sin cadenas de UI en JSX de esas páginas. |
| 0.6 | Reemplazar colores de paleta por tokens semánticos (`success`, `warning`, `info`) definidos en `globals.css` para claro y oscuro. | Sin `bg-amber-`, `text-green-`, `text-amber-` en `src/app` ni `src/components`. |
| 0.7 | Estado = icono + texto + color; eliminar la redundancia badge/"Estado:" en `/canales`. | Cada estado tiene texto; no hay dos elementos que digan lo mismo. |

## Fase 1 — Flujo central: conectar y sincronizar

| ID | Tarea | Criterio de aceptación |
|----|-------|------------------------|
| 1.1 | Página **Fuentes** dinámica: lista real de canales y fuentes desde el servicio existente (sin filas de ejemplo). Columnas: nombre, tipo, estado, última sincronización. | Los datos vienen de la base/servicio; estado vacío con acción primaria. |
| 1.2 | Botón **Sincronizar** por fila y **Sincronizar todo** en cabecera, con estados: en curso, listo, error con acción de reintento. | Una acción por fuente; el resultado es visible sin recargar. |
| 1.3 | Sincronización automática en segundo plano al abrir la app si la última pasó de un umbral (p. ej. 15 min). | Sin acción manual para el caso normal; indicador discreto. |
| 1.4 | Progreso del historial como indicador compacto; pausar/reanudar/reintentar pasan a menú secundario. | El panel no exige atención por defecto. |
| 1.5 | Alta de WhatsApp como **asistente de 3 pasos**: (1) Conectar, con un comando único generado con el token ya incluido y botón de copiar; (2) Escanear QR; (3) Listo, con resumen. Sin variables de entorno ni secretos a mano. | Un operador completa el alta sin leer documentación; el comando no muestra secretos en pantalla salvo el propio comando de copia. |
| 1.6 | Estados de error del asistente con texto accionable: QR caducado (regenerar), gateway no detectado (comando de arranque), token expirado (nuevo comando). | Cada error tiene su acción. |

## Fase 2 — Sistema de diseño y navegación

| ID | Tarea | Criterio de aceptación |
|----|-------|------------------------|
| 2.1 | Escala de tokens: espaciado, tipografía y una única altura de control (inputs y botones `h-10`; `sm` = `h-9` solo en contextos densos documentados). | Un solo valor por rol de control en `button.tsx` e `input.tsx`. |
| 2.2 | Patrones de estado completos (vacío, cargando, error, parcial, éxito) como componentes reutilizables. | Todas las páginas de lista usan el mismo patrón. |
| 2.3 | Navegación agrupada por tarea: **Operar** (Bandeja, Contactos), **Configurar** (Canales, Fuentes, Ajustes), **Admin** (Salud, solo rol admin). | Los ítems por rol se ocultan y no solo se deshabilitan. |
| 2.4 | Formularios: etiquetas visibles, ayuda bajo el campo, error junto al campo, foco en el primer error. | Revisión de los formularios de `canales`, `setup` y `ajustes`. |

## Fase 3 — Verificación

| ID | Tarea | Criterio de aceptación |
|----|-------|------------------------|
| 3.1 | Typecheck, lint y pruebas unitarias del paquete web sin errores nuevos. | Comandos en verde o fallos documentados como preexistentes. |
| 3.2 | Búsqueda automatizada de violaciones: colores de paleta, cadenas fuera de `strings.ts`, voz "usted". | Cero violaciones en código tocado. |
| 3.3 | Revisión de accesibilidad básica (roles, nombres accesibles, contraste en tokens). | Sin hallazgos de severidad ≥ 3 en el código tocado. |
| 3.4 | Actualizar la auditoría y el guion de pruebas: añadir la tarea **T0** (conectar WhatsApp y sincronizar desde cero). | `docs/ux-review/` refleja el estado final. |

## Métricas de salida

- Sin botones sin acción en la navegación.
- Tarea T0 completable sin ayuda y sin pasos manuales de configuración.
- Cero violaciones de tokens, copy y voz en el código tocado.
- Typecheck y lint sin errores nuevos.

## Registro de cierre

### Estado por fase

| Fase | Estado | Notas |
|------|--------|-------|
| 0 — Higiene y consistencia | Implementada | Heredada de la fase anterior; verificada por los greps de 3.2 (paleta y voz sin resultados). |
| 1 — Flujo central | Implementada | Asistente de WhatsApp de tres pasos. En esta fase se revisaron las acciones primarias (ver decisiones). |
| 2 — Sistema de diseño y navegación | Implementada | Estados y `LoadingState` reutilizables; `loading.tsx` en Fuentes, Contactos, Catálogo, Proyectos y Canales. |
| 3 — Verificación | Completada con salvedades | Ver "Qué se verificó" y "Riesgos pendientes". |

### Qué se verificó

- **Web:** `typecheck` 0 errores; `lint` 0 errores (el único error previo, `NodeJS` en `lib/history/attach.ts`, se corrigió tipando el parámetro como `Record<string, string | undefined>`); `test:unit` 45/45.
- **Gateway (`gateway-baileys`):** `typecheck` 0 errores; `lint` 0 errores (3 avisos `no-explicit-any` ya existentes); `test` 81/81 (77 previos y 4 nuevos de emparejamiento).
- **Playwright, `bandeja.spec.ts` (modo mock):** 19 pruebas. Tras la corrección, 2 de 3 ejecuciones completas quedaron en 19/19; en la otra falló 1 (ver riesgos). Con un solo worker: 19/19.
- **Playwright, suite completa (`npx playwright test --workers=2` en `apps/web`, modo mock):** **217 pasan, 31 omitidas (requieren `DATABASE_URL`), 0 fallan**, exit 0, 1.7 min. Ejecución limpia, sin servidores sobrantes de corridas anteriores (esos bloqueaban el puerto 3000 y provocaban esperas sin salida).
- **Greps (3.2):** sin colores de paleta directa en `src/app` ni `src/components`; sin formas de "usted" en `src/app`, `src/components` ni `strings.ts` (la única coincidencia, "Crea el gateway", es imperativo de tú correcto).
- **Contraste (3.3), calculado en WCAG:** claro `success` 5.37:1 sobre fondo y 4.67:1 sobre su tinte `/10`; claro `warning` 7.02:1 y 6.03:1; oscuro `success`, `warning` e `info` por encima de 7:1 en ambos casos; claro `info` 7.11:1 y 6.08:1.
- **Documentación (3.4):** T0 añadida al guion (tabla, sección propia, registro y criterio de tarea crítica) y al formulario de observaciones.

### Decisiones tomadas durante la ejecución

- **Seguridad de `gateway.json` (A.1).** Antes el fichero guardaba en claro el secreto compartido y la clave de cifrado de la sesión, junto al fichero de sesión cifrado con esa misma clave. Ahora se cifra en reposo (AES-256-GCM) con una clave derivada por scrypt de machine-id, usuario y home. Así una copia del directorio a otro equipo no revela los secretos. No se usó una variable de entorno porque reintroduciría un paso manual que rompe D1. El código de emparejamiento no se persiste; el servidor lo marca como usado al canjearlo. Un fichero en claro de una versión anterior se migra al leerlo. Si el fichero no se puede descifrar (otro equipo o usuario), el gateway lo indica y pide un comando nuevo; si hay código nuevo, re-empareja. **Limitación:** no protege frente a alguien que ya ejecute código como ese mismo usuario en esa máquina. El comando de arranque, si quedó en el historial de la shell, sigue ahí: el operador debe limpiarlo.
- **Token `destructive` (3.3).** En claro daba 3.76:1 como texto, y en oscuro 1.98:1. Se oscureció en claro (`0 72% 42%`) y se aclaró en oscuro (`0 75% 70%`) con `destructive-foreground` oscuro en ese tema, para que los botones de fondo destructivo sigan siendo legibles.
- **Tokens `success` y `warning` en claro.** Se bajó la luminosidad para que el tinte `/10` también supere 4.5:1.
- **Asistente de WhatsApp (A.5).** Con comando pendiente ya hay botón de acción (secundario, "Generar comando nuevo"). Sin QR o con QR caducado, "Actualizar QR" es la acción primaria; antes "Regenerar QR" era secundario y el nombre era engañoso, porque solo relee el estado. El contenedor del QR usa `role="group"` con nombre accesible.
- **Landmarks (A.2, A.3).** `/setup` y `/ajustes` usaban `<main>` dentro del `<main>` del layout; ahora son `<div>`. El selector `[aria-current=page]:` de `ajustes/shell.tsx` no era válido en Tailwind y pasa a `aria-[current=page]:`.
- **T0 como tarea crítica.** Se incluye en el criterio de éxito de tareas críticas (T0 a T4) porque es el alta de la fuente de mensajes. Es una decisión de producto que debe confirmar el equipo de usabilidad.

### Riesgos pendientes

- **Playwright, causa de los fallos de bandeja:** no era regresión de código ni estado mutable del mock. Las pruebas pasan aisladas y con un worker. En paralelo, `next dev` compila cada ruta la primera vez que recibe una petición (el overlay mostraba "Compiling" en el momento del fallo) y bajo carga esa compilación supera el plazo de 5 s de `expect`. Corrección en `tests/e2e/bandeja.spec.ts` y `helpers.ts`: esperar la respuesta del POST (`mutationResponse`) antes de comprobar la interfaz en reintento, cambio de modo y aprobación de borrador, igual que ya hacía `sendResponse`. No se relajaron aserciones. Queda una falla intermitente sin diagnosticar: en una ejecución no apareció la fila de Raquel en 30 s tras `goto("/inbox")`; no se reprodujo en las dos siguientes.
- **Flakiness previa:** CRM `Cmd+K` falló en la suite completa y pasó al reejecutarse.
- **Flujo autenticado en vivo y e2e con Postgres:** no se ejecutaron porque no hay base de datos de desarrollo con propietario (31 pruebas omitidas). La T0 no se ha probado con un WhatsApp real ni con el gateway ejecutándose en un equipo real.
- **Copy:** resuelto. Login, registro, `app/page.tsx`, los textos de `instance-check.ts` (detalles y pasos del titular) están en `strings.ts`. `wizard-forms.tsx` ya usaba `strings.setup`. El `<main>` anidado de `admin/health` pasa a `<div>`. `instance-check.ts` importa `strings` con ruta relativa porque `scripts/setup-instance.ts` lo ejecuta fuera del alias `@/`.

## Ronda 2 — login y errores

### Seguridad: credencial por defecto

- **Quitada** `admin@local` / `admin12345678` de `apps/web/src/lib/runtime.ts`. El arranque live ya no crea propietario: solo asegura la fila de instalación. El propietario lo crea `/setup` o el lanzador (`launcher-bootstrap.ts owner`, que pide correo y contraseña al operador). El lanzador no dependía del usuario por defecto.
- Ningún spec de Playwright usaba `admin@local`; los specs live crean sus propios usuarios.
- Greps en `apps/web`, `packages` y `scripts`: `admin12345678` y `admin@local` solo aparecían en `runtime.ts`. Las contraseñas de `tests/e2e` (`contraseña-…-prueba`) son de prueba y se quedan. `packages/mock/src/fixtures.ts` usa `example.com` como datos simulados.

### Causa del cuadro rojo vacío

- `FormMessage` sin texto se renderizaba como `role="alert"` vacío bajo cada campo (versión commiteada), y el `Alert` de error no tenía fallback si el mensaje llegaba vacío. Además las etiquetas no estaban asociadas a sus campos y el formulario no tenía nombre accesible. No pude reproducirlo visualmente (Playwright bloqueado, ver abajo); la causa es la estructura del código.

### Mensajes nuevos (`apps/web/src/app/acceso/auth-errors.ts`, strings `auth.*`)

Credenciales incorrectas (401, mismo mensaje para correo inexistente), demasiados intentos (429), cuenta bloqueada (403), revisar datos (400), sin conexión, acceso no disponible (503 por configuración), base de datos no disponible (503 con `error.reason: "database"`, que añade la ruta de Better Auth), error inesperado con código corto `AUTH-<status>`, instalación pendiente (con enlace a `/setup`) y sesión caducada (`?motivo=caducada`; ningún redirect lo envía todavía).

### Pantallas revisadas

| Pantalla | Riesgo anticipado | Qué se hizo |
|---|---|---|
| Acceso | Recuadro de error vacío; etiquetas sin asociar; sin estado de carga; se pierde el correo; cuadros anidados | Aviso con icono y título; `htmlFor`; `aria-label="Acceso"`; "Entrando…" con botón deshabilitado; solo se borra la contraseña; foco al primer error; `page` ya no anida `Card` |
| Acceso (live, instalación pendiente) | Login que siempre falla sin explicación | Aviso neutral con enlace a `/setup` |
| Admin / salud | Títulos fuera de `strings.ts` | Movidos a `strings.adminHealth` |
| Bandeja (`three-column-inbox`) | `<main>` anidado dentro del `<main>` del layout | Columna de conversación a `<div>` |
| Registro | Error sin fallback | Ya tenía `COPY.registerFallback`; sin cambios |
| Setup, canales, IA | Error renderizado solo si existe | Ya guardados con `state.error ?` ; sin cambios |
| Contactos, catálogo, proyectos, fuentes, ajustes, inbox | No revisadas en detalle en esta ronda | Pendiente de revisión visual |
