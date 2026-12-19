# Plan de cierre — sincronización de WhatsApp, transcripción y merge

Fecha: 2026-12-17. Estado de partida verificado, decisiones tomadas por el director (no por el usuario).

## Estado verificado

- Rama de sincronización: `ux/sincronizacion-lanzador-qa` (9 commits sobre master). Gateway con fixes de envío (`03d22ca`), enviado a WhatsApp y acuse registrado.
- Rama de agentes de IA (de otro agente): `feat/agentes-integracion` (57 commits sobre master). No es nuestra; no se toca salvo para fusionarla.
- Integración de prueba: worktree `/tmp/integracion-wt`, rama `integracion/sincronizacion-agentes` desde master, con ambas ramas fusionadas sin conflictos. Commit `63e4b85` corrige 3 pruebas de exportación desactualizadas.
- Pruebas en la integración: core 725/728 → 728 tras `63e4b85` (pendiente de reconfirmar), db 242 pasan y 133 omitidas (requieren Postgres), contracts 23, mock 216, gateway 146. Web sin probar en la integración.
- Árbol principal (`/home/airhon/Proyectos/multi_chat_gateway`): ~143 archivos sin commitear de varios agentes. Rama activa cambió a `feat/motor-agentes-mcp` por otro agente. **No tocar el árbol principal para trabajo ajeno.**
- Transcripción: motor whisperx instalado con uv en `~/.local/share/uv/tools/whisperx`, con `transformers` fijado a 4.57 y una biblioteca `libctranslate2` corregida (pila no ejecutable). Primera nota real transcrita correctamente en local (modelo small).
- Base de la app: PGlite (Postgres embebido en carpeta) en `.pglite-data`. Copia de seguridad previa: `.pglite-data-pre-voz-20261216`.

## Decisiones tomadas

### D1. Base de datos para pruebas reales: Postgres local en Docker, no Neon
- Motivo: Neon es nube y enviaría datos de chats fuera de la máquina. Postgres local da el mismo motor que producción sin salir del equipo.
- Acción: crear `docker-compose.yml` en la raíz con `postgres:16`, puerto 5432, usuario/clave y base `agency` que coinciden con `.env.example`. Usar el volumen con nombre `mcg_pg`. La clave real va en `.env` (ignorado), no en el compose.
- Verificación: levantar el servicio y correr `DATABASE_URL=postgres://agency:...@localhost:5432/agency pnpm --filter @agency/db test`. Objetivo: las 133 omitidas pasan o se documentan una a una con causa.
- PGlite se mantiene para pruebas rápidas y para la app en desarrollo.

### D2. Segunda nota de voz: no es necesaria
- La primera nota ya se transcribió bien con el motor. La segunda solo serviría para probar el trabajador automático en directo.
- Decisión: probar el trabajador sin el usuario. Se usa la nota real ya guardada (`apps/web/data/media/...`, objeto `698fabc3...`), se pone en estado pendiente y se ejecuta un ciclo del trabajador. Verificar en la base que queda `transcrita` con el texto esperado.

### D3. Motor de transcripción: dentro del proyecto, con instalación reproducible
- No se mete PyTorch ni los binarios en git (son gigas y no se versionan).
- Se crea `scripts/transcription/` con `pyproject.toml` y `uv.lock` pinados (torch 2.5.1 cpu, transformers<5, whisperx 3.4.5, setuptools<81, speechbrain<1.1, lightning 2.1.4) y un script `install.sh` que crea el entorno en `scripts/transcription/.venv` (ignorado por git).
- La app llama a ese entorno por ruta relativa al repo. La caja de herramientas `/home/airhon/Agentic_Toolbox` queda como herramienta del usuario, no como dependencia del proyecto.
- Parche de la biblioteca `libctranslate2`: se documenta en el script de instalación como paso (copiar la librería y quitar `PF_X` del segmento `PT_GNU_STACK`), no se hace a mano.

### D4. Lockfile: un solo regenerado, en la rama de integración
- Se regenera `pnpm-lock.yaml` una vez, en `integracion/sincronizacion-agentes`, después de incluir los cambios de web de sincronización (qrcode, @types/qrcode) y el paquete `packages/mcp-client`.
- Criterio de aceptación: `pnpm install --frozen-lockfile` pasa en la integración y en master tras el merge.
- Nunca editar el lockfile en el árbol principal con trabajo ajeno sin commitear.

### D5. Cambios de web de sincronización: se commitean en la integración
- Lista de archivos de web propios (los que tocó el trabajo de sincronización, exportación, ruta local de envío y transcripción). Se copian a la integración, sin los archivos del agente de IA.
- Verificación: `tsc --noEmit` en `apps/web`, `vitest run` en `apps/web`, y las pruebas e2e que no requieran base real.

### D6. Merge a master: solo cuando todo esté verde
- Criterio de merge: pruebas unitarias verdes en core, db (con Postgres D1), contracts, mock, gateway y web; typecheck verde; `pnpm install --frozen-lockfile` pasa.
- Método: `git merge --no-ff integracion/sincronizacion-agentes` en master. Sin squash, para conservar la historia.
- El director hace el merge por sí mismo cuando se cumplan los criterios. No pide permiso al usuario.

### D7. Ramas y worktrees: se conservan; se limpian solo las fusionadas
- No se borran ramas que tengan commits no fusionados.
- Worktrees de agentes: se listan con `git worktree list`; se eliminan solo si su rama ya está en master y no tienen cambios sin commitear.

### D8. Commits y push
- El director hace commits locales con mensajes en español y la línea `Co-Authored-By: Claude Haiku 5.5 <noreply@anthropic.com>`.
- Push: no se hace. El usuario no lo ha pedido y no hay remoto de trabajo confirmado. Si más adelante se pide, el director lo hace.

## Plan de ejecución (orden)

1. **Base (D1):** crear `docker-compose.yml`, levantar Postgres, correr las pruebas de db contra él. Entregable: informe con cuántas pasan y cuáles fallan con causa.
2. **Transcripción (D3, D2):** crear `scripts/transcription/`, instalar desde cero en un entorno limpio, verificar con la nota real. Entregable: transcripción por el trabajador automático con estado `transcrita` en la base.
3. **Web de sincronización (D5):** copiar a la integración los archivos propios, typecheck y pruebas de web.
4. **Lockfile (D4):** regenerar una vez, verificar `--frozen-lockfile`.
5. **Verificación completa:** todas las pruebas de todos los paquetes en la integración, con Postgres levantado.
6. **Merge (D6):** `--no-ff` a master si todo está verde. Si algo falla, no se mergea y se registra la causa.
7. **Limpieza (D7):** worktrees fusionados.
8. **Informe final:** qué pasa, qué no, cifras reales. Sin "funciona" sin prueba.

## Lo que el usuario no decide

Nada técnico. El director decide instalación, versiones, commits, merges y limpieza. El usuario solo recibe informes. Excepciones que sí requieren al usuario: borrar datos del usuario (WhatsApp, chats) y enviar mensajes a terceros distintos del número de prueba.

## Anexo urgente (2026-12-17): medios del historial no llegan

Prioridad sobre la transcripción. Estado observado: unas 150 notas de voz registradas en la base; ninguna con audio en `apps/web/data/media/` salvo la recibida en directo. Sin audio no hay transcripción y la IA no puede responder a esos mensajes.

Pasos, en orden:
- a. Medir (sub agentes, sin tocar la app viva): mensajes de medios en el historial; cuántos tienen objectKey; trabajos de medios en la cola del gateway y su estado (pendiente, hecho, muerto); error más frecuente en el log.
- b. Clasificar el fallo: (a) nunca se encola la descarga, (b) la descarga falla, (c) la subida falla, (d) la subida dice OK y el archivo no queda guardado.
- c. Arreglar la causa, no el síntoma. Antes de cualquier cambio: copia de la base y del almacenamiento.
- d. Verificar con cifras: cuántos medios del historial quedan con audio guardado. Solo después, probar la transcripción sobre ese lote.

Criterio de aceptación: al menos una muestra de notas del historial (no solo la de directo) con audio guardado y transcripción correcta.

El número de D2 queda superado: la prueba con notas del historial depende de que el audio llegue primero.

## Paso 9. Cierre de higiene (último, después del informe final)

Objetivo: que en el equipo quede solo lo que pertenece a la aplicación, dentro de su ecosistema, sin residuos fuera.

Qué se hace, en este orden, y solo al terminar todos los carriles:
1. Mover dentro del proyecto lo que debe conservarse: copias de bases y respaldos desde `~/.cache/mcg-backups/` a `.backups/` del repo (ignorado por git). El worktree de integración sale de `/tmp` a una ruta dentro del ecosistema del proyecto, y se elimina después de fusionar.
2. Eliminar residuos fuera del proyecto, verificando antes que no los usa ningún proceso:
   - `/tmp` de la app y de los agentes: temporales, cachés y directorios `tmp??????` de Python generados por nuestras herramientas.
   - `~/.cache/mcg-tmp` (temporales de los agentes).
   - `~/.local/share/uv/tools/whisperx`: instalación manual sustituida por `scripts/transcription/.venv`. Solo se borra tras comprobar que la app usa el venv del proyecto.
   - `~/.cache/whisperx_transcriber` (caché de modelos): se conserva si el motor del proyecto lo usa; si no, se elimina.
3. No tocar: `.pglite-data`, `apps/web/data/media`, los datos del usuario ni cualquier carpeta `vs_*` o de otro agente sin revisión previa.
4. Verificar con cifras: `df -h /tmp` antes y después, tamaño del proyecto, y que la app arranca desde el ecosistema del proyecto.
