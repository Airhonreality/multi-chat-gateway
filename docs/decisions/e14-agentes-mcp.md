# E14: motor de agentes en grafo, herramientas configurables y MCP

- **Estado:** aceptada (plan de ejecución)
- **Fecha:** 2026-12-15
- **Decisor:** titular del proyecto (autorizó ejecución autónoma, incluidos commits en la rama de trabajo)
- **Documentos relacionados:** `docs/04-ia-y-fuentes.md`, `docs/decisions/e9-motor-ia.md`, `packages/llm-provider`, `packages/core/src/ai`

## Contexto

El motor de IA (E9) tiene etapas fijas (analyzer, generator, validator, policy, dispatch) y roles cerrados en tipos (`AiRole`, `LlmRole`). Las herramientas son una unión cerrada (`TOOL_NAMES` en `packages/core/src/ai/tools.ts`) con un `switch` de ejecución. No existe código MCP. El único adaptador real (`packages/llm-provider`) es de Anthropic y no está conectado al runtime; la clave guardada en ajustes nunca se lee. El runtime en vivo usa `SimulatedLLM`.

Objetivo: que el operador diseñe N agentes, cada uno con su modelo, contexto, herramientas y esquema de salida, y los encadene en un flujo. Las herramientas deben poder venir de bases de datos, servidores MCP y APIs HTTP, configuradas desde la UI.

## Decisión

### 1. Proveedores

- Adaptador genérico `OpenAICompatibleLLM` (`packages/llm-provider/src/openai-compatible.ts`) para cualquier proveedor con API de chat completions (OpenRouter, DeepSeek, OpenAI).
- Descubrimiento de modelos por `listModels` (`GET {base}/models`). Los nombres de modelo nunca se fijan en el código: la UI los toma de la lista del proveedor.
- Verificación de una conexión con `probeModel` (llamada de 1 token). En OpenRouter listar no valida la clave.

### 2. Agentes

Un agente es una versión inmutable con:

- conexión y modelo;
- instrucciones (plantillas con variables);
- fuentes de contexto declaradas;
- herramientas permitidas, por id de registro;
- esquema de salida (JSON Schema generado desde la definición del campo);
- límites: pasos de herramientas (máximo 6), tiempo por llamada y coste.

### 3. Flujos

- Grafo dirigido **acíclico** (DAG) en la v1. Un ciclo se rechaza al publicar.
- Aristas con condiciones **deterministas** sobre campos de la salida del nodo origen (igual, distinto, pertenece, booleano). Ningún LLM decide el ruteo.
- Un nodo está marcado como `final`; su `replyText` pasa al validador.
- Entrada a los nodos por plantillas `{{nodo.<id>.salida.<campo>}}`. El estado del turno acumula salidas de nodos y el registro de todas las herramientas llamadas.
- Publicación crea una versión inmutable del flujo. Cada `ai_run` guarda el id de versión del flujo y de cada agente.
- El pipeline actual (E9) queda como plantilla predefinida de flujo, para no romper sus 134 pruebas.

### 4. Validador

- La capa determinista verifica la respuesta del nodo `final` contra **todas** las herramientas del estado del turno, no solo las del último nodo.
- Las reglas de grounding existentes (E9) no cambian.

### 5. Herramientas como registro

Cada herramienta tiene: id estable (`origen.nombre`), origen (`interna`, `base_datos`, `mcp`, `http`), esquema de entrada en JSON Schema, bandera de solo lectura, tiempo máximo y tope de tamaño de resultado.

- `interna`: las cinco actuales, reescritas como entradas del registro.
- `mcp`: servidor configurado por HTTP (streamable) o stdio. Stdio solo para administradores, con lista blanca de comandos y sin shell. Descubrimiento con `tools/list`. Ejecución con `tools/call`. Usar el SDK oficial de MCP.
- `base_datos`: conexión con usuario de solo lectura, verificada al guardar. Tablas o vistas en lista blanca. Se generan herramientas concretas por tabla. **El modelo nunca escribe SQL.** La organización se inyecta en el servidor.
- `http`: endpoints declarados con autenticación por secreto.

### 6. Seguridad

- Resultados de MCP, base de datos y HTTP son datos no confiables: van al contexto como bloques delimitados, como los mensajes de clientes (doc 04, sección 3).
- El modelo nunca envía `organizationId`.
- En la v1, los agentes que hablan con clientes solo pueden usar herramientas de solo lectura.
- Secretos de conexiones (claves MCP, cadenas de conexión) como secretos de nivel 1, sin valores en la respuesta de la API ni en logs.

### 7. Persistencia

Tablas nuevas: `agents`, `agent_versions`, `flows`, `flow_versions`, `tool_sources`, `tool_defs`. Configuración en `jsonb` validada con Zod en la aplicación. Migración con Drizzle.

### 8. Ejecución de pruebas y calidad

- Cada paso tiene pruebas antes de pasar al siguiente. Pruebas unitarias con `fetch` y transporte MCP simulados; pruebas de integración con un servidor MCP en proceso.
- Cada cambio pasa `typecheck`, `test` y `depcruise` del repo.
- Sin claves reales, las pruebas no miden la calidad del modelo. Eso queda pendiente hasta tener una clave de OpenRouter, y se documenta como tal.

## Alternativas consideradas

| Alternativa | Por qué no se eligió |
|---|---|
| Lienzo libre de grafo | Difícil de hacer accesible; las pruebas de a11y del proyecto lo harían costoso. Se revisa en una versión posterior. |
| Ciclos en el grafo desde la v1 | Requiere límites de visitas y detección de bucles; se difiere hasta tener flujos reales que lo necesiten. |
| Ruteo por el LLM | No es auditable ni reproducible. |
| SQL generado por el modelo | Riesgo de fuga entre organizaciones y de escritura. Se usan herramientas por tabla. |
| MCP stdio para cualquier usuario | Equivale a ejecutar comandos arbitrarios. Solo administradores, con lista blanca. |

## Riesgos conocidos

- Los presupuestos de tiempo de E9 (5 s por llamada, 20 s total) no alcanzan para flujos de varios agentes. Hay que definirlos por flujo.
- Modelos sin soporte de herramientas nativo: el bucle usa salida estructurada (un paso por turno), no depende de herramientas nativas.
- Calidad de respuesta sin medir hasta tener modelo real. Las evals de E9 miden la lógica del pipeline, no el modelo.
- Ningún flujo se envía automáticamente hasta cerrar el bug de descifrado de mensajes entrantes (ver conversación de inbox); mientras tanto, todo queda como borrador.

## Estado de ejecución

Se registra en `docs/decisions/e14-estado.md` a medida que cada bloque se completa.
