# Ronda autónoma de estabilidad

Ejecuta sin supervisión la ronda descrita en `docs/ronda-estabilidad-siguiente.md`. Una cadena de sesiones de Claude Code, cada una programando el despertador de la siguiente.

## Cómo funciona

1. **Arranque (único):** el timer `ronda-autonoma.timer` despierta el equipo el 25 de diciembre de 2026 a la 01:00 (Bogotá) y lanza `ejecutar-ronda.sh`.
2. **Sesión:** `ejecutar-ronda.sh` pone una alarma de respaldo a 7 h, lanza Claude con esfuerzo alto y espera a que termine.
3. **Despertador del agente:** al cerrar, Claude programa la siguiente alarma con `programar-despertador.sh <minutos>` (30 a 60 min).
4. **Suspensión:** si la misión sigue abierta, el equipo se suspende. La alarma RTC lo despierta.
5. **Reanudación:** un hook de systemd-sleep, al volver de suspensión, lanza `ejecutar-ronda.sh --reanudacion`. Ese comando solo actúa si el despertador ya venció.
6. **Fin:** Claude crea el archivo `DONE` y cancela el despertador, o el plazo (31 de diciembre, 23:59) detiene la cadena.

Nunca hay dos sesiones a la vez: un candado lo impide.

## Archivos

| Archivo | Quién lo usa | Función |
|---|---|---|
| `prompt-ronda.md` | Claude | Instrucciones, criterios de misión completa y reglas. |
| `ejecutar-ronda.sh` | systemd, hook, Claude no | Compuertas, alarma de respaldo, sesión, alarma de caída y suspensión. |
| `programar-despertador.sh` | Claude | Escribe el epoch del próximo despertador. No requiere root. |
| `instalar-despertador.sh` | Tú, una vez, con sudo | Instala la infraestructura root y las unidades de systemd. |
| `root/ronda-despertador-rtc` | root (vía systemd) | Lee el epoch y programa la alarma RTC. Valida: 10 dígitos, en el futuro, máximo 48 h. |
| `root/ronda-autonoma-reanudar` | root (hook de sleep) | Relanza la sesión al volver de suspensión. |

Los componentes root se copian a `/usr/local/sbin` y `/usr/lib/systemd/system-sleep`, propiedad de root. No son enlaces al repo: así el agente no puede cambiar código que se ejecuta como root.

## Puesta en marcha

1. Revisa el plan sin instalar nada:
   ```bash
   scripts/autonomo/instalar-despertador.sh --dry-run
   scripts/autonomo/ejecutar-ronda.sh --dry-run --forzar
   ```
2. Instala (pedirá tu contraseña, una sola vez):
   ```bash
   sudo scripts/autonomo/instalar-despertador.sh --instalar
   ```
3. Revisa el estado:
   ```bash
   scripts/autonomo/instalar-despertador.sh --estado
   ```

## Condiciones

- **El equipo debe quedar suspendido, no apagado.** La alarma RTC despierta desde suspensión. Un equipo apagado del todo normalmente no se enciende con systemd.
- La alarma del RTC debe estar permitida en BIOS.
- Claude Code debe tener sesión iniciada para el usuario `airhon`.
- El cierre usa `systemctl suspend`, que debe estar permitido a tu sesión de escritorio (logind). Si falla, el registro lo dice y la alarma queda programada.

## Registros

- Log de cada ejecución: `~/.local/state/ronda-autonoma/logs/`.
- Registro de la misión: `docs/ronda-estabilidad-log.md` (lo escribe Claude).
- Journal de arranque: `journalctl -u ronda-autonoma.service`.
- Despertador actual del agente: `scripts/autonomo/programar-despertador.sh --ver`.

## Desinstalar

```bash
sudo scripts/autonomo/instalar-despertador.sh --desinstalar
```

## Permisos y límites

Claude tiene permiso total sobre el código, el repo, la base viva y el gateway activo. Dos límites permanentes: no enviar mensajes de WhatsApp a contactos reales (solo al número de prueba) y no escanear QR durante la ejecución. No hay push ni merge: el trabajo queda en la rama `ronda/estabilidad-2026-12-25` para revisión.

El escaneo del QR lo hace el usuario a las 7:30 am, cuando despierte. Al terminar la fase 1, Claude deja `docs/ronda-estabilidad-solicitud-qr.md` con lo que debe confirmar ese escaneo.

Riesgos que conviene tener presentes:
- El archivo del despertador lo escribe el usuario del proyecto. El servicio root solo acepta un epoch entre ahora y 48 h, así que no puede programar algo fuera de ese rango.
- Si la sesión se cae por cuota, la alarma de respaldo de 7 h o la de caída de 60 min mantienen la cadena.
- Si la cadena se rompe (por ejemplo, el equipo se apaga), nadie la retoma. El registro indicará hasta dónde llegó.
