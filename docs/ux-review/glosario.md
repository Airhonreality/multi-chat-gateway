# Glosario de la interfaz

Fuente de verdad del vocabulario de la aplicación para el usuario (WS-F, plan maestro de usabilidad, CG-21, CG-32, CG-33, M-01, M-02, M-08). Todo copy visible vive en `apps/web/src/lib/strings.ts`. Cada concepto tiene un único término; los términos sustituidos figuran en la columna "No usar".

## Los 8 términos

| Término | Significado para el usuario | No usar en la interfaz |
|---|---|---|
| **canal** | Un número de WhatsApp conectado a la aplicación, por QR o por Cloud API. | fuente, gateway, instancia (de WhatsApp), conexión como sustantivo de la tarjeta |
| **organización** | La cuenta de la empresa que usa la aplicación. Hay una por instalación. | instancia, agencia, equipo (como grupo de personas) |
| **conversación** | El hilo de mensajes con un contacto. | chat, hilo |
| **borrador** | Respuesta propuesta (por la IA o por ti) que se revisa antes de enviarse. | propuesta, draft |
| **modo IA / modo humano** | Quién responde en una conversación: la IA o una persona. Se muestran como "Modo IA" y "Modo humano". | modo automático, IA activa como nombre del modo, "Pasar a humano", "Activar IA" |
| **etapa** | Fase comercial de un contacto en el embudo (CRM). En el panel de contexto se llama "Etapa". | fase, estado del contacto |
| **cotización** | Presupuesto formal con ítems, impuestos y validez. T6 no está disponible en esta versión: el término existe en `strings.quote` pero no se muestra al usuario. | presupuesto, oferta |
| **perfil de modelo** | Combinación de modelos de IA por etapa (analizar, redactar, validar) que se elige en Ajustes de IA. | perfil de IA, modo de IA |

### Decisiones de término

- **canal** sustituye a "fuente" y a "gateway". La pantalla **Fuentes** pasa a llamarse **Sincronización** en el menú (la ruta `/sources` no cambia y no se muestra). Su título es "Sincronización de canales". Motivo: el usuario ya entiende "canal" desde Canales, y la pantalla solo sincroniza canales.
- **gateway** desaparece de la interfaz. El proceso local que mantiene un canal se describe como "comando de arranque" y "el canal", sin nombrar el componente técnico.
- **organización** es el nombre de la cuenta. "Instancia" y "agencia" se sustituyen por "organización" (la cuenta) o por "instalación" (la copia de la aplicación que se prepara). Ver el punto siguiente.
- **"Agency Core"** (`strings.app.title`, `logoInitials: "AC"`) se mantiene como **nombre de marca**. Es el nombre del producto, no un concepto de la cuenta del usuario, y cambiarlo es una decisión del propietario del producto. No cuenta como "agencia" en M-08 porque es el nombre en inglés de la marca. Si el propietario decide cambiarlo, es un cambio de una línea en `app.title`.
- **equipo** como grupo de personas se sustituye por "organización" o por "agentes". Para el ordenador donde corre el comando de arranque se usa **"ordenador"** (M-08 lo prohíbe a propósito: el término "equipo" ya no aparece en copy de usuario).
- **instalación** se usa para la copia de la aplicación que se prepara (asistente de `/setup`, nombre de la instalación). **organización** para la cuenta de la empresa. Son conceptos distintos, pero ambos sustituyen a "instancia" en el copy de usuario.

## Lista negra (M-01 y M-02)

Términos que no pueden aparecer en `strings.ts` para el usuario. El test `apps/web/src/lib/strings.test.ts` falla si aparecen fuera de la lista blanca:

- Infraestructura y vendors: SETUP_TOKEN, Baileys, Vercel, Neon, Inngest, Ably.
- Nombres de campos en inglés de Meta: Verify token, Access token, App Secret.
- Comandos y rutas de desarrollo: `pnpm `, `setup:`, `docs/`, "ola 2".
- Término de M-08 (sustitutos ya definidos arriba): instancia, agencia, equipo.

Las variables de entorno (DATABASE_URL, DATA_MODE, APP_URL, etc.) tampoco se muestran al novato. Si un dato del servidor las devuelve, el copy las describe en lenguaje llano.

## Lista blanca

Excepciones justificadas. Solo se permiten en la línea donde aparecen, con el marcador `lista-blanca:` en un comentario de la misma línea de `strings.ts`.

| Texto | Línea | Motivo |
|---|---|---|
| "App Secret" dentro de la ayuda del campo de Cloud API | `canales.cloudApi.appSecretHelp` | El operador copia el valor de Meta, donde el campo se llama así. La ayuda lo explica en una frase: "Clave secreta de la app. En Meta aparece como App Secret." |
| "Verify token" dentro de la ayuda del campo de Cloud API | `canales.cloudApi.verifyTokenHelp` | Igual que el anterior: es el nombre del campo en el panel de Meta. La ayuda explica que es un texto que tú eliges. |

Si una futura cadena necesita un término de la lista negra, añádela aquí con su motivo y márcala en `strings.ts`.

## Textos que se mantienen (sin cambio de término)

- "Cloud API" como nombre de producto de WhatsApp (WhatsApp Cloud API).
- "Token de acceso" del campo de Meta: es el nombre en español del campo y no está en la lista negra.
- "Meta for Developers" en la ayuda de la instalación, porque es el sitio donde el operador crea la app de WhatsApp.
