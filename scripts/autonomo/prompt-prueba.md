Esta es una PRUEBA de la cadena de despertador y sesión. No hagas trabajo de la misión, no toques el código ni la base, no envíes nada a WhatsApp.

Haz exactamente esto, con herramientas:

1. Crea el directorio `~/.local/state/ronda-autonoma/prueba/` si no existe.
2. Escribe en `~/.local/state/ronda-autonoma/prueba/registro.txt` una línea por cada dato: fecha y hora local (`date`), usuario (`whoami`), directorio (`pwd`), versión de Claude (`claude --version`), y el resultado de `scripts/autonomo/programar-despertador.sh --ver` (ejecutado desde el repo).
3. Crea un archivo visible en el escritorio: `~/Escritorio/PRUEBA-cadena-ok.txt`. Su contenido es la misma fecha y hora del paso 2 y la frase `Claude se activó solo desde el despertador.`
4. Muestra una notificación de escritorio con `notify-send "Ronda autónoma" "Prueba de cadena OK: Claude se activó desde el despertador"`. Si falla, escribe el error literal en el registro.
5. Imprime en la salida la misma información y termina con la línea `PRUEBA_OK`.

No programes ningún despertador ni cambies nada más. Si algún paso falla, escribe el error literal en el registro y sigue con el siguiente.
