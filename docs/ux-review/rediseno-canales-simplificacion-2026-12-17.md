# Rediseño de Canales: de panel de desarrollador a app para personas

**Fecha:** 2026-12-17
**Alcance:** `/canales`, `/sources` (Sincronización), y el asistente de WhatsApp (QR).
**Estado:** propuesta. No se ha cambiado código de UI todavía.

## 1. Diagnóstico

Captura del usuario (primera org, alta de WhatsApp): la pantalla pide "Nombre del gateway", muestra "Paso 1 · Conecta el gateway", "Crea el gateway y copia el comando de arranque" y un botón "Crear gateway". Un usuario nuevo no sabe qué es un gateway y no tiene por qué saberlo.

Problemas concretos, con referencias al código:

| # | Problema | Dónde |
|---|----------|-------|
| P1 | El concepto "gateway" aparece en la UI. El usuario quiere "conectar mi WhatsApp". | `canales/whatsapp-wizard.tsx`, `strings.ts` (`wizard.connectIntro`, `gatewayName`) |
| P2 | Pide un nombre que no necesita. Ya existe un nombre por defecto ("WhatsApp"). | `strings.canales.baileys.wizard.defaultName`, `actions.ts:97` |
| P3 | Muestra un comando para copiar como camino normal. El clic de "Conectar" ya crea el canal y arranca el gateway en el backend, pero solo si la app puede lanzar el proceso (`MCG_REPO_DIR`). Sin lanzador, la UI cae al camino de comando. | `actions.ts:75-105`, `whatsapp-wizard.tsx` (`launcher`) |
| P4 | Tres pasos con stepper (Conectar / Escanear QR / Listo) para una acción que debería ser una. | `Stepper`, `STEPS` |
| P5 | Texto largo en cada paso. La explicación de cada estado tiene dos o tres frases. | `strings.canales.baileys.estado.texto`, `wizard.*Intro` |
| P6 | Sincronización es una pantalla aparte (`/sources`), con la misma insignia de estado, el mismo botón "Conectar" y un botón "Sincronizar" por fila. Duplica lo que ya está en Canales. | `sources/page.tsx`, `nav-groups.ts:41` |
| P7 | "Historial de mensajes" y "Eventos recientes" son paneles técnicos visibles en la página principal. | `canales/page.tsx` (`HistoryImportPanel`, `<details>` de eventos) |
| P8 | Cloud API e Instagram ocupan espacio con "Próximamente" plegado. Confunde más de lo que informa. | `canales/page.tsx` (sección inferior) |
| P9 | Vocabulario de infraestructura: "gateway", "pairing", "token de emparejamiento", "latido", "sesión", "reiniciar", "detener". | `strings.ts` |

**Lo que sí está bien (y se mantiene):** la máquina de estados `estadoDelCanal` (`estado-canal.ts`) es una fuente única y clara. Auto-arranque al abrir la pantalla, el QR se refresca solo, `Conectar` nunca mata un gateway vivo. El backend ya hace casi todo el trabajo; el problema está en cómo se presenta.

## 2. Principio de diseño

> El usuario ve **WhatsApp**, su **estado** y **un botón**. Nada más en la pantalla principal.

Reglas:

1. Sin palabras de infraestructura en la superficie: nada de "gateway", "comando", "token", "latido", "sesión".
2. Sin pasos visibles. El flujo se mueve por estado: la tarjeta cambia sola cuando algo ocurre.
3. Una acción primaria por tarjeta. Lo secundario va en un menú "⋯".
4. Sincronización dentro de la tarjeta del canal. Se elimina `/sources` como página.
5. Lo técnico (eventos, comandos de arranque, reinicio/detención) vive en "Avanzado", plegado y fuera del camino normal.

## 3. Pantalla propuesta: `/canales`

Una sola pantalla con una tarjeta por canal. Sin stepper, sin formularios de nombre.

### 3.1 Tarjeta WhatsApp: estados

**A. Sin conectar** (estado inicial)

```
┌──────────────────────────────────────────────────┐
│  WhatsApp                       ● Sin conectar  │
│                                                  │
│  [        Conectar WhatsApp        ]            │
└──────────────────────────────────────────────────┘
```

**B. Al pulsar "Conectar" (QR en la misma tarjeta)**

```
┌──────────────────────────────────────────────────┐
│  WhatsApp                      ● Esperando QR   │
│                                                  │
│            ┌──────────────┐                      │
│            │   [  QR  ]   │   Abre WhatsApp en   │
│            │              │   tu teléfono y      │
│            └──────────────┘   escanea el código. │
│                                                  │
│  El código cambia solo cada minuto.              │
└──────────────────────────────────────────────────┘
```

Al pulsar, la tarjeta pasa a "Esperando QR" sin cambiar de página. El QR aparece cuando el backend lo tenga. El refresco de 5 s ya existe.

**C. Conectado**

```
┌──────────────────────────────────────────────────┐
│  WhatsApp                        ● Conectado    │
│  Los mensajes llegan en directo.                 │
│                                                  │
│  Sincronizado hace 3 min     [ Sincronizar ]     │
│  Historial de mensajes  ▸                        │
│                                          ⋯       │
└──────────────────────────────────────────────────┘
```

**D. Error o reconectar**

```
┌──────────────────────────────────────────────────┐
│  WhatsApp                  ● Necesita atención  │
│  Se desconectó. Vuelve a escanear el código.    │
│                                                  │
│  [        Volver a conectar        ]             │
└──────────────────────────────────────────────────┘
```

El menú "⋯" contiene: "Reiniciar", "Desconectar", "Ver actividad" (eventos recientes). Son acciones que existen hoy (`reiniciarWhatsAppAction`, `detenerWhatsAppAction`, `strings.canales.events`).

### 3.2 Tarjetas secundarias

Cloud API e Instagram salen de la pantalla principal. Se muestran solo cuando estén disponibles, o en una línea discreta "Próximamente: WhatsApp Cloud API, Instagram". Una tarjeta "Próximamente" no debe ocupar sitio.

### 3.3 Sincronización

- Se elimina `/sources` como página. `/sources` redirige a `/canales`.
- El botón "Sincronizar" pasa a la tarjeta del canal.
- "Sincronizar todo" desaparece (con un solo canal no aporta). Vuelve cuando haya varios.
- La sincronización automática ya tiene su política (`AUTO_SYNC_STALE_MS` = 15 min en `canales/sync-policy.ts`). Se aplica al abrir la pantalla si la última pasó de ese umbral, sin botón. Hoy se dispara desde la página de fuentes (`sources/actions.ts:56`); hay que moverlo a `canales`.
- El estado de sincronización es una línea de texto ("Sincronizado hace 3 min"). Sin tabla.

### 3.4 Historial de mensajes

Es una fila plegada dentro de la tarjeta conectada ("Historial de mensajes ▸"). Dentro: progreso compacto y, si hay que hacer algo (pausado, error), un botón. El panel actual (`HistoryImportPanel`) se conserva como contenido de ese desplegable, sin cambios de backend.

## 4. Copy: de técnico a humano

| Hoy (técnico) | Propuesta |
|---|---|
| Paso 1 · Conecta el gateway | (no se muestra) |
| Crear el gateway y copia el comando de arranque… | (no se muestra en el camino normal) |
| Nombre del gateway / Por ejemplo: Oficina | (no se pide; nombre por defecto "WhatsApp") |
| Crear gateway | Conectar WhatsApp |
| Escanear QR | Escanea el código con tu teléfono |
| Volver a arrancar WhatsApp | Volver a conectar |
| Actualizar QR | Nuevo código |
| Sin conexión / Desconocido | Sin conectar |
| Reconectando… | Conectando… |
| Revisar WhatsApp | Necesita atención |
| Sincronizar / Sincronizada hace… | Sincronizado hace 3 min |
| Historial de mensajes | Historial de mensajes |
| Eventos recientes | Actividad |
| Reiniciar / Detener | Reiniciar / Desconectar |

Regla de voz: tuteo (decisión D2 de `plan-mejora-ux.md`).

## 5. Lo que el backend necesita para este diseño

Hay una decisión que no se puede resolver solo con la interfaz.

**Hoy:** el clic de "Conectar" crea el canal y arranca el gateway (`connectGatewayAction`), pero solo si la app puede lanzar el proceso en la máquina del usuario (`MCG_REPO_DIR` definido). Sin eso, la pantalla no puede hacer nada y cae al comando de terminal. Eso es exactamente lo que se ve en la captura.

El navegador no puede arrancar un programa en el equipo del usuario. Por eso hay tres caminos:

| Opción | Qué pasa para el usuario | Coste |
|---|---|---|
| **A. Lanzador de escritorio (recomendada ahora)** | Se instala una vez (un instalador o icono que arranca la app y el gateway). Después, "Conectar" funciona con un clic. | Empaquetar el lanzador. El backend no cambia. |
| B. Gateway en el servidor | No hay que instalar nada. El QR se muestra en la web. | Cambia la decisión D1 (`plan-mejora-ux.md`): la sesión de WhatsApp pasa al servidor. Hay que revisar riesgos y cumplimiento. |
| C. Mantener el comando, con mejor copy | Un solo comando, con botón de copiar y explicación en una frase. | El usuario sigue teniendo que abrir una terminal. No resuelve el problema de fondo. |

**Recomendación:** A a corto plazo, B como objetivo si la app se va a usar fuera del equipo del operador. **Esto es una decisión tuya**, porque cambia dónde vive la sesión de WhatsApp. Mientras tanto, la nueva UI funciona en ambos casos: con lanzador, un clic; sin lanzador, la tarjeta muestra un paso único de instalación, no un comando.

Otros cambios de backend, menores:

1. `createBaileysGatewayAction` y el campo "Nombre del gateway" se quedan solo para el camino avanzado. La UI llama directamente a `connectGatewayAction`.
2. Estado sin lanzador: `textoDelEstado` y `connectNoLauncher` deben devolver un texto de instalación, no de comando.
3. Mover el disparo de la sincronización automática de `sources` a `canales`.

## 6. Plan de implementación

Fase 1 (UI, sin cambios de backend): nueva tarjeta con los estados A-D, texto simplificado, eliminar stepper y campo de nombre, sincronización dentro de la tarjeta, `/sources` redirige a `/canales`, Cloud API e Instagram salen de la pantalla principal.

Fase 2 (pruebas): tests de estado de la tarjeta (`estado-canal.test.ts` ya cubre la lógica), prueba de regresión del flujo "Conectar → QR → Conectado" con el lanzador y sin él, y revisión con la captura del usuario.

Fase 3 (decisión y lanzador): elegir A o B (sección 5).

## 7. Lo que no está verificado

- **No he ejecutado la app ni visto la UI en el navegador.** El análisis sale del código y de la captura.
- **La captura no coincide con el código actual.** La captura muestra "Crear gateway" y "Paso 1 · Conecta el gateway"; el árbol de trabajo (`strings.ts`) dice "Crear canal" y `wizard.connectIntro`. Puede ser una build anterior. Hay que confirmarlo en la instancia que usa el usuario.
- No he probado el comportamiento de la sincronización automática movida a `canales`.
