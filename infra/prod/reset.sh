#!/bin/sh
# Borra la pila de producción con sus datos y la levanta de nuevo. BORRA VOLÚMENES.
# Los certificados viven en el proyecto del proxy y no se tocan. Nunca imprime secretos.
set -eu
set +x

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
PROJECT=${DEMO_PROJECT:-ticketera-demo}

log() {
  echo "$(date '+%Y-%m-%dT%H:%M:%S%z') reset: $1"
}

fail() {
  log "$1" >&2
  exit 1
}

. "$ROOT/infra/prod/common.sh"

# Lista cerrada: `down -v` nunca puede caer sobre otro proyecto. ticketera-f9 es el de los ensayos.
case "$PROJECT" in
  ticketera-demo | ticketera-f9) ;;
  *) fail "DEMO_PROJECT solo admite ticketera-demo o ticketera-f9; no se borró nada." ;;
esac

# El cerrojo es la carpeta del repo. deploy.sh ya lo trae tomado en el descriptor 9.
[ "${DEMO_LOCK_HELD:-}" = 1 ] || exec 9<"$ROOT"
flock -n 9 || fail "hay otro reinicio o despliegue en curso; no se borró nada."

[ -f "$ROOT/.env" ] || fail "falta .env; no se borró nada."
read_web_local_port "$ROOT/.env" ||
  fail "WEB_LOCAL_PORT en .env no es un puerto (WEB_LOCAL_PORT=3200, sin comillas ni espacios); no se borró nada."
export COMPOSE_PROFILES=

# Clave nueva solo en el entorno: las cookies de antes del reinicio dejan de servir.
secret=$(openssl rand -hex 32) || fail "openssl falló; no se borró nada."
[ "${#secret}" -eq 64 ] || fail "openssl devolvió una clave incompleta; no se borró nada."
export JWT_SECRET="$secret"

# Lo que impediría volver a levantar se comprueba antes de borrar.
# El error de Compose puede copiar una línea de .env con su secreto: no se muestra.
compose config --quiet 2>/dev/null ||
  fail "la configuración de Compose no es válida (¿.env incompleto o sin RELEASE?); no se borró nada."
docker network inspect ticketera-edge >/dev/null 2>&1 ||
  fail "falta la red ticketera-edge; no se borró nada."
find_missing_images || fail "no se pudo leer la lista de imágenes; no se borró nada."
[ -z "$MISSING_IMAGES" ] || fail "faltan imágenes: $MISSING_IMAGES; no se borró nada."

start() {
  compose up -d --wait --wait-timeout 300 --no-build
}

log "borrando la pila $PROJECT y sus datos"
compose down -v --remove-orphans || fail "no se pudo bajar la pila."
log "levantando la pila"
if ! start; then
  log "el arranque falló; un reintento"
  start || fail "el arranque falló dos veces."
fi
log "listo"
