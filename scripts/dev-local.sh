#!/usr/bin/env bash
# Compatibilidad: el lanzador oficial es scripts/launcher/multichatgateway.sh (puerto 50298).
# Este script solo lo invoca, para que `pnpm dev:local` siga funcionando.
exec bash "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/launcher/multichatgateway.sh" "$@"
