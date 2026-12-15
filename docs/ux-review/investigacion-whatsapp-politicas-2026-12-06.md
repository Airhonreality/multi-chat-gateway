# Investigación: políticas de WhatsApp, historial y límites para clientes no oficiales

Fecha de la investigación: 2026-12-06
Alcance: solo lectura. No se han modificado archivos del repositorio, salvo este informe.

Leyenda de etiquetas:
- **VERIFICADO (oficial)**: texto leído en una fuente de WhatsApp o Meta (FAQ, términos, documentación de desarrolladores, blog oficial).
- **VERIFICADO (prensa/secundaria)**: afirmación de un medio o de un proveedor que cita una fuente oficial, sin leer la fuente oficial directamente.
- **SUPUESTO (foro)**: experiencia de usuarios, issues de GitHub, blogs de terceros o afirmaciones sin fuente. No es política de WhatsApp.

Nota de método: las fechas "Última actualización" son las que muestran las propias páginas. Algunas páginas no muestran fecha, y en esos casos se indica.

---

## 1. Qué es oficial y qué es rumor

### 1.1 Dispositivos vinculados y sincronización de historial

| Afirmación | Etiqueta | Fuente |
|---|---|---|
| Se pueden vincular hasta cuatro dispositivos además del teléfono principal ("hasta cuatro dispositivos vinculados y un teléfono a la vez"). | VERIFICADO (oficial) | https://faq.whatsapp.com/647349420360876 (FAQ de WhatsApp Business); también https://faq.whatsapp.com/1317564962315842 ("vincular hasta cuatro dispositivos") |
| Los dispositivos vinculados se cierran si el teléfono no se usa durante más de 14 días. | VERIFICADO (oficial) | https://faq.whatsapp.com/647349420360876 ("se cerrará la sesión en ellos si no usas el teléfono durante más de 14 días") |
| La misma FAQ de Business dice también "Desconectaremos de forma automática los dispositivos vinculados después de 30 días de inactividad". Las dos reglas aparecen en la misma página y no están aclaradas. | VERIFICADO (oficial), pero contradictorio | https://faq.whatsapp.com/647349420360876 |
| La otra FAQ habla de iniciar sesión en el teléfono "cada 14 días" para la cuenta de WhatsApp Business. | VERIFICADO (oficial) | https://faq.whatsapp.com/1317564962315842 |
| Algunos dispositivos vinculados no muestran hasta un año de historial de chat. WhatsApp dice que trabaja en una solución y que, mientras tanto, el historial completo se ve en el dispositivo principal. Sin fecha de corrección. | VERIFICADO (oficial) | https://faq.whatsapp.com/647349420360876 y https://faq.whatsapp.com/1317564962315842 |
| Al vincular un dispositivo, el teléfono principal cifra un paquete con los mensajes de los chats recientes y envía la clave por un mensaje cifrado de extremo a extremo. El dispositivo vinculado guarda los mensajes en su base local y después borra las claves. | VERIFICADO (oficial) | Meta Engineering, 14-07-2021: https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/ |
| Cada dispositivo tiene su propia clave de identidad. Antes, una sola clave cubría la cuenta. Los datos sincronizados también van cifrados de extremo a extremo entre dispositivos. | VERIFICADO (oficial) | https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/ |
| Los dispositivos vinculados pueden seguir funcionando aunque el teléfono tenga la batería agotada. | VERIFICADO (oficial) | https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/ |
| No hay documento oficial que describa el "history sync" o un "on-demand" de historial en la API de terceros, ni límites de tasa publicados para la transferencia de historial. | Hallazgo de ausencia (no encontrado) | Búsqueda en faq.whatsapp.com y developers.facebook.com (ver sección 2) |
| Los mensajes del historial llegan a Baileys por el evento `messaging-history.set`. Con `syncFullHistory` y `shouldSyncHistoryMessage`, el comportamiento depende de la versión. | SUPUESTO (foro) | https://github.com/WhiskeySockets/Baileys/discussions/2551 ; https://github.com/WhiskeySockets/Baileys/issues/2414 |
| En Baileys v7 algunos mensajes históricos llegan solo con `@lid` y sin número de teléfono, y no hay forma fiable de resolverlos. | SUPUESTO (foro, sin respuesta aceptada) | https://github.com/WhiskeySockets/Baileys/discussions/2551 |
| `ON_DEMAND` puede quedar filtrado por `shouldSyncHistoryMessage` cuando `syncFullHistory` es falso. El workaround comentado es `syncType !== 2`. | SUPUESTO (foro, un issue de Hermes) | https://github.com/NousResearch/hermes-agent/issues/11951 (ver también https://github.com/WhiskeySockets/Baileys/issues/2083) |
| Baileys v7.0.0-rc.6 eliminó `loadMessages` y `requestMessageHistorySync` según un issue. | SUPUESTO (foro) | https://github.com/WhiskeySockets/Baileys/issues/2083 (referencia citada en búsqueda; no leído completo) |

Historial de la página de WhatsApp sobre transferencia de chats: https://faq.whatsapp.com/general/chats/about-transferring-chats devolvió 404 en la consulta. No se pudo verificar su contenido.

### 1.2 Términos y uso automatizado

| Afirmación | Etiqueta | Fuente |
|---|---|---|
| Términos de servicio para consumidores: prohibido acceder "a través de medios automatizados", hacer ingeniería inversa, crear cuentas por medios automatizados, crear software o APIs que funcionen de forma sustancialmente igual a los servicios, y enviar "bulk messaging, auto-messaging, auto-dialing". La página muestra "Last updated: January 4, 2021". | VERIFICADO (oficial, fecha 2021 mostrada por la página) | https://www.whatsapp.com/legal/terms-of-service |
| Términos de WhatsApp Business App (vigentes desde 23-09-2026 según la página): prohibido desarrollar o usar aplicaciones que interactúen con los servicios sin consentimiento previo por escrito; crear software o APIs que funcionen de forma parecida para uso no autorizado; ingeniería inversa; scraping o extracción de datos; usar los servicios "en varios dispositivos a la vez", salvo mediante herramientas que WhatsApp proporcione; y no respetar robots.txt. Sanciones: "limit, throttle, suspend, or terminate". | VERIFICADO (oficial) | https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-App |
| Meta Terms for WhatsApp Business Platform (actualizadas 23-09-2026): en las restricciones, "por medios automatizados o de otro tipo" no se debe extraer datos ni crear API "que funcionen de forma muy parecida" a la plataforma. Suspensión inmediata si Meta determina que se han incumplido los términos (§5.3). | VERIFICADO (oficial) | https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform |
| Business Messaging Policy (última actualización 23-09-2026): la automatización es válida dentro de la ventana de atención de 24 horas; fuera de ella solo se pueden enviar plantillas aprobadas; se necesita opt-in explícito; spam prohibido; se deben respetar las solicitudes de bloqueo o baja; WhatsApp puede "limitar o eliminar tu acceso" si hay envíos a gran escala sin autorización. | VERIFICADO (oficial) | https://whatsappbusiness.com/es-la/policy/ (redirección desde https://business.whatsapp.com/policy) |
| Términos de terceros agentes (3P Agents), 25-08-2026: no se pueden usar agentes de terceros para eludir los términos, controles de acceso o protecciones técnicas de terceros, ni para eludir los mecanismos de bloqueo, denuncia o consentimiento de WhatsApp. | VERIFICADO (oficial) | https://www.whatsapp.com/legal/third-party-agents-terms |
| Business Terms (página de índice de términos de empresa): al leerla no aparecen cláusulas sobre automatización, bots, scraping ni clientes no oficiales; remite a otros documentos (Business App Terms y Business Platform Terms). | VERIFICADO (oficial, página de índice) | https://www.whatsapp.com/legal/business-terms |
| Prensa de 2019 y posteriores: WhatsApp avisa de que GB WhatsApp y WhatsApp Plus violan los términos. Los usuarios reciben un aviso de "cuenta temporalmente baneada" y, si no migran a la app oficial, la cuenta puede ser bloqueada de forma permanente. WhatsApp recomienda hacer copia de seguridad antes de migrar. | VERIFICADO (prensa/secundaria, 2019 y posteriores). No leí la FAQ oficial que cita la prensa | https://gulfnews.com/business/warning-whatsapp-banning-accounts-of-subscribers-using-unsupported-versions-1.1552552143320 ; https://ubergizmo.com/2019/03/whatsapp-banning-users-running-modified-apps |
| No se encontró en fuentes oficiales ninguna frase que nombre literalmente "clientes no oficiales" como prohibidos. El efecto práctico se deduce de las cláusulas sobre automatización, ingeniería inversa y APIs que replican el servicio. | Interpretación nuestra | Secciones anteriores |

### 1.3 Cloud API, límites y diferencias

| Afirmación | Etiqueta | Fuente |
|---|---|---|
| Cloud API: 80 mensajes por segundo por número de teléfono de forma predeterminada, subida automática hasta 1.000 mps. Error `130429` si se supera el nivel. Los límites de throughput son por número, pero siguen sujetos al límite de cuenta de WhatsApp Business. | VERIFICADO (oficial) | https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput |
| Límite de mensajes iniciados a usuarios únicos en 24 horas: empieza en 250 (TIER_250). Escala a 2.000, 10.000, 100.000 e ilimitado. La escala depende de la calidad y se calcula a nivel de portfolio de negocio. | VERIFICADO (oficial) | https://developers.facebook.com/docs/whatsapp/messaging-limits |
| Cloud API: se usa Graph API para enviar y webhooks para recibir eventos. La página no habla de dispositivos vinculados ni de historial. Mensajes con cifrado Signal. | VERIFICADO (oficial) | https://developers.facebook.com/docs/whatsapp/cloud-api/overview |
| Embedded Signup: flujo de registro para proveedores y empresas. Incluye un flujo de "coexistencia" con la app de WhatsApp Business que convierte la cuenta existente en una cuenta de mensajería compatible. La página no habla del historial de chats existente. | VERIFICADO (oficial) | https://developers.facebook.com/docs/whatsapp/embedded-signup |
| La API oficial de la nube no ofrece historial de chats de la app de consumo. Esto no está documentado como tal; es la lectura de las páginas consultadas. | Interpretación nuestra | Páginas de Cloud API y Embedded Signup |
| Límites de tasa del API de Graph (solicitudes por segundo): la página de Cloud API dice "automáticamente escala el uso dentro de sus límites de tasa", sin cifras. Un proveedor (360dialog) dice que cada WABA tiene un límite de llamadas que se reparte entre números. | VERIFICADO (oficial, sin cifras); cifras de 360dialog son VERIFICADO (prensa/secundaria) | https://developers.facebook.com/docs/whatsapp/cloud-api/overview ; https://docs.360dialog.com/docs/messaging/capacity-quality-rating-and-messaging-limits |

### 1.4 Usernames, BSUID y LID

| Afirmación | Etiqueta | Fuente |
|---|---|---|
| Usernames (anuncio, 30-06-2026): no hay directorio público; hay que conocer el username exacto para escribir por primera vez. El número sigue vinculado a la cuenta. Se pueden reservar nombres antes del despliegue general, y el despliegue completo llega "más adelante este año". Longitud 3-35 caracteres. | VERIFICADO (prensa que cita la comunicación de WhatsApp) | https://www.aljazeera.com/news/2026/6/30/whatsapp-to-let-users-go-by-usernames-not-phone-numbers |
| Username key: un segundo factor opcional. Sin él, los contactos nuevos no pueden escribir. | VERIFICADO (prensa/secundaria) | https://www.which.co.uk/news/article/whatsapp-usernames-whats-changing-and-why-it-matters-avprt1r1bWYj (fecha de artículo 9-07-2026) |
| BSUID (business-scoped user ID): identificador estable que Meta comparte con las empresas desde abril de 2026, en lugar del número para nuevos usuarios con username. Es único por portfolio de empresa. Aparece en `user_id` y `recipient_user_id` de los webhooks. No cambia con el username. Se regenera si el usuario cambia de número. | VERIFICADO (oficial) | https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids |
| Calendario de BSUID y usernames para empresas: webhooks con BSUID desde principios de abril de 2026 (la fecha se movió del 31-03 a "early April" según el changelog); reserva de usernames de empresa desde el 29-06-2026; envío a BSUID desde julio de 2026. Los números de teléfono podrían no llegar en los webhooks si el usuario tiene username y no hay contacto reciente de los últimos 30 días. | VERIFICADO (oficial) | https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids (changelog) |
| Límite de cambios de username por número de empresa: hasta 2 veces en cualquier periodo rodante de 14 días. | VERIFICADO (oficial, changelog) | https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids (entrada del 23-10-2026) |
| "LID" aparece en los issues de Baileys como un identificador oculto por usuario que no se puede revertir a número de teléfono. Un artículo en portugués lo llama "Linked Identity". No aparece en las páginas oficiales de Meta/WhatsApp consultadas. | SUPUESTO (foro). No verificado en fuentes oficiales | https://github.com/WhiskeySockets/Baileys/issues/1737 ; https://github.com/WhiskeySockets/Baileys/issues/2414 |
| Baileys: "no hay API para revertir un LID a número" y "no hay garantía de recuperación para LIDs solo de historial". | SUPUESTO (foro) | https://github.com/WhiskeySockets/Baileys/discussions/2551 |

Conclusión sobre LID: el término LID se usa en la comunidad de Baileys para el identificador `@lid`. No se encontró documentación oficial de WhatsApp que lo defina. La documentación oficial de Meta usa BSUID y username.

---

## 2. Límites y riesgos publicados

Límites publicados oficialmente:
- Dispositivos vinculados: 4 + 1 teléfono (VERIFICADO).
- Sesión de dispositivo vinculado: 14 días sin uso del teléfono (VERIFICADO), y la misma FAQ menciona 30 días de inactividad (VERIFICADO, contradictorio).
- Cloud API: 80 mps por número, hasta 1.000 mps (VERIFICADO).
- Mensajes iniciados por día: TIER_250 y escalado (VERIFICADO).
- Usernames: 2 cambios por número en 14 días (VERIFICADO).

Límites NO publicados (búsqueda sin resultados oficiales):
- Límite de tasa para la transferencia o sincronización de historial en dispositivos vinculados.
- Límite de tasa para la API de Baileys (es un cliente no oficial, no hay límite de WhatsApp documentado para ese caso).
- Número de sesiones de historial por día.
- Umbrales de "volumen" que disparan el baneo para clientes no oficiales.

Riesgos documentados por WhatsApp (oficiales):
- Envío a gran escala sin autorización: limitar o eliminar acceso (Business Messaging Policy).
- Suspensión o terminación por incumplimiento de términos (Meta Terms, WhatsApp Business App Terms).
- Uso de software o APIs que replican el servicio: prohibido (Terms).

Riesgos del ecosistema no oficial (SUPUESTO, foro):
- Baileys issue #1869 "High number of bans on WhatsApp!" (abierto 05-10-2025, cerrado como completado 24-12-2025, con comentarios hasta mayo de 2026). Un usuario perdió cinco cuentas bot en una semana. Las bans afectaron a v7.0.0-rc3 a rc6 y v6.7.x. Hay sospechas de detección automatizada basada en métricas y relación con el despliegue de LID. Se mencionaron bans por mensajes reenviados, por añadir bots a grupos y por mensajes en ráfaga. No hay causa raíz confirmada. https://github.com/WhiskeySockets/Baileys/issues/1869
- Blog de Operator.io (30-05-2026, actualizado 23-09-2026): afirma que WhatsApp "treats unofficial clients as something to detect" y que los números usados por clientes no oficiales pueden ser restringidos o baneados. Esas afirmaciones no tienen fuente. Su recomendación de Telegram es promocional. https://operator.io/blog/debugging-openclaw-whatsapp-baileys
- Blogs de proveedores con "olas de baneo cada 2-3 meses" o estadísticas de porcentajes de baneo: sin fuente trazable. No usar como dato. https://kraya-blog-platform.vercel.app/whatsapp-automation-ban-risk
- Mitigación de terceros (baileys-antiban): limitación de tasa para grupos. No verificada. https://github.com/kobie3717/baileys-antiban

---

## 3. Qué comportamiento parece seguro para un cliente no oficial, con evidencia

Esta sección describe lo que las fuentes oficiales no prohíben explícitamente y lo que reduce el riesgo según la evidencia disponible. No es garantía de que no haya baneo. Un cliente no oficial no tiene una zona segura documentada por WhatsApp.

1. **Mantener un único cliente vinculado por cuenta, dentro del límite de 4 dispositivos.** Evidencia: límite oficial de 4 (VERIFICADO). La cláusula de "varios dispositivos a la vez" de los términos de Business App refuerza la idea de no duplicar sesiones.
2. **Mantener vivo el teléfono principal.** Usarlo al menos cada 14 días para que la sesión vinculada no se cierre. Evidencia: FAQ oficial (VERIFICADO).
3. **No depender del historial completo en el dispositivo vinculado.** WhatsApp reconoce que algunos dispositivos no muestran hasta un año. Evidencia: FAQ oficial (VERIFICADO).
4. **No enviar mensajes en masa ni automáticos a números que no han dado opt-in.** Evidencia: Business Messaging Policy (VERIFICADO) y ToS de consumo (VERIFICADO).
5. **Respetar las solicitudes de bloqueo, baja y STOP.** Evidencia: Business Messaging Policy y Business App Terms (VERIFICADO).
6. **Tratar el LID o el BSUID como identificador de clave, no como número.** Persistir un mapa LID-teléfono cuando aparezca en mensajes en vivo; no asumir que el historial trae el número. Evidencia: issues y discusiones de Baileys (SUPUESTO, foro), aunque la limitación técnica está descrita por los mantenedores.
7. **Usar la API oficial de Cloud API para mensajería empresarial de terceros.** Evidencia: límites publicados y coexistencia documentada (VERIFICADO).
8. **Cadencia de envío conversacional.** Un proveedor cita la recomendación de "mantener la conversación en vez de enviar en ráfaga". Evidencia: solo blog de proveedor (SUPUESTO).

Lo que NO es seguro (según las cláusulas oficiales):
- Reenviar a gran volumen, enviar a contactos sin opt-in, scraping de contactos o de grupos, o usar el cliente para uso comercial masivo.
- Modificar o desensamblar el cliente oficial, o interceptar tráfico. Esto no aplica a un cliente que implementa el protocolo de forma independiente, pero las cláusulas de ingeniería inversa de los términos son generales y el riesgo legal está en el texto.

---

## 4. Restricciones que no debemos romper

Lista de control para el equipo. Cada punto indica la fuente.

1. **No enviar mensajes en masa ni automatizados a números sin opt-in.** Business Messaging Policy; ToS de consumo (sección "bulk messaging, auto-messaging").
2. **No enviar fuera de la ventana de 24 horas con mensajes libres en la Cloud API.** Solo plantillas aprobadas. Business Messaging Policy.
3. **Respetar la baja (STOP, bloqueo) en todos los canales.** Business Messaging Policy; Business App Terms §4.
4. **No hacer scraping de datos de usuarios ni de grupos.** Business App Terms §5(f); Meta Terms §4.1(f).
5. **No eludir robots.txt ni controles de acceso o protecciones técnicas de terceros.** Business App Terms §6(l); Third-party agents terms.
6. **No usar varios dispositivos a la vez salvo mediante herramientas de WhatsApp.** Business App Terms §5(b). Aplicar con criterio al caso de clientes no oficiales.
7. **No crear API o software que funcione de forma sustancialmente igual al servicio y ofrecerlo a terceros.** ToS de consumo; Meta Terms §4.1(h).
8. **No hacer ingeniería inversa de la app ni de la plataforma.** ToS de consumo; Business App Terms §5(e); Meta Terms §4.1(e).
9. **No usar la cuenta para mensajes que parezcan spam o engañosos.** Business Messaging Policy.
10. **No crear cuentas por medios automatizados.** ToS de consumo.
11. **No usar cuentas de otros usuarios sin autorización.** Business App Terms §6(c).
12. **Mantener el teléfono principal conectado al menos cada 14 días.** FAQ oficial.
13. **No prometer historial completo en dispositivos vinculados.** FAQ oficial (problema de un año).
14. **Respetar la regla de un username por número y el límite de 2 cambios en 14 días si se implementa username.** Changelog oficial de BSUID.
15. **No asumir que el LID se puede convertir a número.** Documentado en foro de Baileys; tratar como restricción técnica.

---

## 5. Diferencias: Cloud API frente a protocolo multi-dispositivo

| Aspecto | Cloud API (Business Platform) | Multi-dispositivo (Web/Baileys, cliente no oficial) |
|---|---|---|
| Quién lo ofrece | Meta, con contrato y aprobación | WhatsApp para la app oficial; Baileys y whatsmeow son proyectos independientes |
| Autorización | Contrato de Business Platform, Embedded Signup | Sin contrato; sesión vinculada por QR o código |
| Límites | 80 mps por número, 250 inicial de usuarios únicos en 24 h (VERIFICADO) | No publicados (sin límite oficial para cliente no oficial) |
| Historial | Webhooks; no se habla de historial de la app de consumo | Sincronización de historial desde el teléfono; problema de un año; mensajes históricos a veces sin número (VERIFICADO el problema; SUPUESTO los detalles de Baileys) |
| Identificadores | BSUID y usernames para nuevos usuarios (VERIFICADO) | Número y `@lid` (LID no documentado oficialmente) |
| Riesgo de baneo | Suspensión contractual (VERIFICADO) | Baneo automático, sin proceso documentado; relatos de olas de baneo (SUPUESTO) |
| Cifrado | Signal en mensajes, TLS en API (VERIFICADO) | Signal entre dispositivos vinculados (VERIFICADO), cliente no oficial depende de su implementación |

---

## 6. Resumen (máximo 25 líneas)

1. WhatsApp documenta oficialmente hasta 4 dispositivos vinculados más el teléfono (VERIFICADO).
2. La sesión de un dispositivo vinculado se cierra tras más de 14 días sin usar el teléfono. La FAQ de Business también dice "30 días de inactividad" (VERIFICADO, contradictorio).
3. Algunos dispositivos vinculados no muestran hasta un año de historial; WhatsApp dice que trabaja en la solución (VERIFICADO).
4. El historial se transfiere cifrado desde el teléfono; cada dispositivo tiene su clave (VERIFICADO, Meta Engineering 2021).
5. No hay límites de tasa publicados para la transferencia de historial (no encontrado).
6. Los términos de consumo prohíben automatización, ingeniería inversa, bulk messaging y APIs que repliquen el servicio (VERIFICADO; última actualización mostrada: 2021).
7. Los términos de Business App (vigentes 23-09-2026) prohíben scraping, ingeniería inversa, software no autorizado y uso en varios dispositivos a la vez (VERIFICADO).
8. Cloud API: 80 mps por número, 1.000 con subida automática; error 130429 (VERIFICADO).
9. Usuarios únicos iniciados en 24 h: empieza en 250 (VERIFICADO).
10. Usernames: sin directorio público; número sigue vinculado; username key opcional (VERIFICADO prensa/oficial).
11. BSUID es el identificador que recibe la empresa para usuarios con username; llega desde abril de 2026 (VERIFICADO).
12. Límite de cambio de username: 2 veces en 14 días por número de empresa (VERIFICADO, changelog).
13. LID no está definido en documentación oficial de Meta consultada; es término de la comunidad Baileys (SUPUESTO).
14. Baileys v7: mensajes de historial con `@lid` sin número y sin forma fiable de resolverlos (SUPUESTO, foro).
15. Baileys issue #1869 documenta olas de baneo en v6.7.x y v7 rc; sin causa confirmada (SUPUESTO).
16. Operator.io afirma detección de clientes no oficiales sin fuente (SUPUESTO).
17. WhatsApp avisó en 2019 que GB WhatsApp y similares llevan a baneo temporal y permanente (VERIFICADO prensa).
18. Ningún documento oficial trata explícitamente sobre "clientes no oficiales" con esa frase; el riesgo se deduce de las cláusulas de automatización.
19. Lo que parece más seguro: un solo cliente vinculado, teléfono activo cada 14 días, cero bulk, respetar STOP (VERIFICADO en parte).
20. No hay regla oficial de "conversación natural" ni de cadencia para clientes no oficiales; el consejo es SUPUESTO.
21. Restricción clave: nada de scraping, ingeniería inversa, ni bypass de robots.txt o controles.
22. Para envíos comerciales, la vía oficial es Cloud API con plantillas aprobadas y opt-in.
23. No se verificó la página de "transferir chats" (404) ni el blog oficial sobre multi-dispositivo (404 en la consulta).
24. Recomendación operativa: tratar el baneo como riesgo no controlable; documentar la cuenta y el uso en el producto.
25. Próximo paso útil: leer el issue de Baileys #1869 completo y seguir el changelog de BSUID de Meta antes de cambiar el comportamiento del gateway.

---

## 7. Lista de URLs consultadas

Fuentes oficiales WhatsApp / Meta (leídas):
1. https://faq.whatsapp.com/647349420360876
2. https://faq.whatsapp.com/1317564962315842
3. https://faq.whatsapp.com/878854700132604/?cms_platform=android (contenido truncado, sin datos nuevos)
4. https://www.whatsapp.com/legal/terms-of-service
5. https://www.whatsapp.com/legal/business-terms
6. https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-App
7. https://www.whatsapp.com/legal/WhatsApp-Terms-for-WhatsApp-Business-Platform
8. https://www.whatsapp.com/legal/third-party-agents-terms
9. https://www.facebook.com/legal/Meta-Terms-for-WhatsApp-Business-Platform
10. https://whatsappbusiness.com/es-la/policy/
11. https://engineering.fb.com/2021/07/14/security/whatsapp-multi-device/
12. https://developers.facebook.com/docs/whatsapp/messaging-limits
13. https://developers.facebook.com/docs/whatsapp/cloud-api/overview
14. https://developers.facebook.com/docs/whatsapp/embedded-signup
15. https://developers.facebook.com/documentation/business-messaging/whatsapp/throughput
16. https://developers.facebook.com/docs/whatsapp/business-scoped-user-ids
17. https://blog.whatsapp.com/ (página índice, sin posts relevantes)

Fuentes oficiales no disponibles o sin contenido útil:
18. https://blog.whatsapp.com/making-whatsapp-multi-device (no disponible)
19. https://faq.whatsapp.com/general/chats/about-transferring-chats (404)
20. https://developers.facebook.com/docs/whatsapp/cloud-api/guides/whatsapp-business-app-coexistence (404)
21. https://www.whatsapp.com/legal/business-solution-terms (redirige a facebook.com; no leído en la sesión)

Prensa y terceros (VERIFICADO prensa / secundaria):
22. https://www.aljazeera.com/news/2026/6/30/whatsapp-to-let-users-go-by-usernames-not-phone-numbers
23. https://www.which.co.uk/news/article/whatsapp-usernames-whats-changing-and-why-it-matters-avprt1r1bWYj
24. https://www.twilio.com/en-us/blog/products/whatsapp-just-changed-how-customers-identify-themselves
25. https://www.braze.com/resources/articles/summer-2026-whatsapp-identity-features
26. https://docs.360dialog.com/docs/messaging/capacity-quality-rating-and-messaging-limits
27. https://gulfnews.com/business/warning-whatsapp-banning-accounts-of-subscribers-using-unsupported-versions-1.1552552143320
28. https://ubergizmo.com/2019/03/whatsapp-banning-users-running-modified-apps

Foro, GitHub y blogs (SUPUESTO):
29. https://github.com/WhiskeySockets/Baileys
30. https://github.com/WhiskeySockets/Baileys/issues/1869
31. https://github.com/WhiskeySockets/Baileys/issues/1737
32. https://github.com/WhiskeySockets/Baileys/issues/2414
33. https://github.com/WhiskeySockets/Baileys/discussions/2551
34. https://github.com/WhiskeySockets/Baileys/issues/2083
35. https://github.com/NousResearch/hermes-agent/issues/11951
36. https://github.com/tulir/whatsmeow
37. https://github.com/kobie3717/baileys-antiban
38. https://operator.io/blog/debugging-openclaw-whatsapp-baileys
39. https://kraya-blog-platform.vercel.app/whatsapp-automation-ban-risk

Nota sobre cobertura: se listan 39 URLs. Unas 28 aportaron contenido utilizable en el informe; el resto dio 404, redirección no seguida, contenido truncado o solo resultados de búsqueda. Las demás dieron 404, redirección no seguida o contenido truncado. Las fechas de las páginas oficiales de términos son las que muestran las páginas en la consulta de 2026-12-06. No hay confirmación de la vigencia actual de los textos de 2021 y 2026 más allá de lo que muestran las páginas.
