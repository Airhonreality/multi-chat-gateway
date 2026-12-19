# Backlog del director — puntos abiertos

Fuente: anexo "cierre de puntos abiertos" (2026-12-17). Regla del usuario: no borrar datos del usuario ni enviar mensajes a terceros sin consulta. Todo lo demás lo decide el director y se reporta con cifras.

Carriles (cada uno con un sub director que delega en sub agentes):
- C1 Datos y conversaciones: ítems 1 y 2 (prioridad alta).
- C2 Envíos: ítem 3 (prioridad alta).
- C3 Medios e historial (ver anexo de medios en plan-cierre): cruce de fallos de subida.
- C4 Calidad y pruebas: ítems 4, 5, 6, 7, 8, 9.

| Ítem | Descripción | Prioridad | Carril | Estado |
|---|---|---|---|---|
| 1 | Pérdida por restauración | Alta | C1 | Hecho (lectura). Sin conversaciones perdidas entre 14-dic 21:10 y 15-dic 07:31. 3 mensajes salientes (21:45, 21:54 x2) faltan en la restaurada, pero ya están en la viva. La base dañada no abre (PGlite aborta); su contenido no está verificado |
| 2 | Conteos (7 vs 802; 815 completos) y 183 mensajes faltantes | Alta | C1 | Hecho. El 7 es el Postgres Docker, no la app. Los 183 no son pérdidas: 173 están en conversaciones sin chat_jid. Hallazgo: `history_state` vale `pending` en las 826 filas |
| 3 | Envíos de "prueba envio 3 (director)" a 573126314409@s.whatsapp.net | Alta | C2 | Hecho (solo lectura). Hay 2 envíos en base: A 2026-12-15 14:33 Bogotá, estado unknown, sin provider id, sin rastro en cola ni log; B 14:37, estado sent, provider id 3EB0E99CDA51069231638A, en cola `done`. Decisión del usuario pendiente |
| 4 | Estados de WhatsApp: contar y preparar lista, no borrar | Media | C4 | Hecho. 2 estados en PGlite (15-dic y anteriores), 0 en history.sqlite. Lista en /tmp/c4-item4-estados.txt (no subir al repo). Borrar requiere tu consulta |
| 5 | Script de unión de conversaciones (par con 2.973 salientes): revisar en copia, no aplicar | Media | C4 | Revisado, NO aplicado. El par no tiene ningún entrante y el vínculo @lid-número no está en contact_identities. Recomendación: no aplicar sin confirmar el vínculo |
| 6 | Pruebas de exportación (`packages/core/test/export-conversations.test.ts`): verificar expectativas | Media | C4 | Hecho. 26/26 en el archivo; core 612/612 en 35 archivos |
| 7 | Partes simuladas en ruta real | Media | C4 | Hecho, commit 55a6dc6. source-sync en live lanza SourceSyncNotConnectedError; token realtime responde 404. Web 268→275 en verde. Sin verificar: conectores reales y e2e |
| 8 | Pruebas omitidas (requieren Postgres) | Alta (criterio de merge) | C4 | Hecho. packages/db con Postgres (agency_test): 375/375 pasan, 0 omitidas, 38/38 ficheros. Repeticiones: 6/6 verdes (maxWorkers 1 y 3). Sin reproducir el fallo intermitente de agents-repo; 3 SIGKILL con workers por defecto (presión de memoria). Hipótesis: setup compartido en agents-repo-contract.ts. Sin cambio de código |
| 9 | Capturas con datos personales | Baja | C4 | Hecho en parte, commit 6e1bd53: 14 de 15 anonimizadas. Pendiente tu decisión: los originales siguen en el historial de git. Borrarlos requiere consulta |

Prioridad absoluta: el anexo de medios (ver `plan-cierre-2026-12-17.md`).
