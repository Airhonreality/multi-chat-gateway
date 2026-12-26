Esta es una PRUEBA de larga duración: comprueba que la sesión sobrevive a la suspensión por inactividad. No hagas trabajo de la misión ni toques el código ni la base.

Haz exactamente esto, con herramientas:

1. Ejecuta el comando `sleep 420` (7 minutos exactos) y no hagas nada más mientras espera.
2. Después de la espera, escribe en `~/.local/state/ronda-autonoma/prueba/registro-espera.txt` la fecha y hora local (`date`) y la línea `espera completada`.
3. Crea o actualiza el archivo `~/Escritorio/PRUEBA-cadena-ok.txt` con la fecha y hora del paso 2 y la frase `Sesión larga completada sin suspensión.`
4. Muestra una notificación: `notify-send "Ronda autónoma" "Prueba larga OK: la sesión sobrevivió a la espera"`. Si falla, escribe el error literal en el registro.
5. Imprime `PRUEBA_OK` y termina.

No programes ningún despertador. Si algún paso falla, escribe el error literal en el registro y sigue.
