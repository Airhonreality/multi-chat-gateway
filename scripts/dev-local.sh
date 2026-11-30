#!/usr/bin/env bash
set -e

ROOT="/home/airhon/Proyectos/multi_chat_gateway"
cd "$ROOT"

ENV_FILE=".env.local"

# --- Crear .env.local SOLO si no existe (una sola vez, nunca más) ---
if [ ! -f "$ENV_FILE" ]; then
  MK=$(openssl rand -base64 32)
  AS=$(openssl rand -base64 32)
  cat > "$ENV_FILE" <<EOF
DATA_MODE=live
CHANNEL_MODE=real
NODE_ENV=development
APP_URL=http://localhost:3000
DATABASE_URL=
DB_DRIVER=pglite
PGLITE_DATA_DIR=./.pglite-data
ENCRYPTION_MASTER_KEY=$MK
AUTH_SECRET=$AS
REALTIME_MODE=sse
EOF
  mkdir -p .pglite-data
  echo "Creado $ENV_FILE (una sola vez). Base de datos local en .pglite-data"
else
  echo "$ENV_FILE ya existe. No se modifica."
fi

# --- Instalar dependencias si falta ---
if [ ! -d node_modules ]; then
  echo "Instalando dependencias (una sola vez)..."
  pnpm install
fi

# --- Levantar app ---
echo "Iniciando multichatgateway en http://localhost:3000 ..."
nohup pnpm --filter web dev > /tmp/multichatgateway.log 2>&1 &
WEB_PID=$!
disown $WEB_PID 2>/dev/null || true

# Esperar a que responda
for i in $(seq 1 60); do
  if curl -s http://localhost:3000 > /dev/null 2>&1; then
    echo "App lista: http://localhost:3000"
    break
  fi
  sleep 1
done

# Abrir navegador
if command -v xdg-open > /dev/null 2>&1; then
  xdg-open http://localhost:3000
elif command -v open > /dev/null 2>&1; then
  open http://localhost:3000
else
  echo "Abre manualmente: http://localhost:3000"
fi

echo "Listo. Inicia sesión, luego ve a /canales y escanea el QR con WhatsApp."
echo "Logs en: /tmp/multichatgateway.log"
echo "Para detener: pkill -f 'next dev'"
