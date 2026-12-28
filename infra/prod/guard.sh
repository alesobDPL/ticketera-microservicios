#!/bin/sh
# Vigilante de disco, para ejecutar cada pocos minutos: si la base de la demo crece demasiado o queda poco
# espacio, la reinicia (BORRA SUS DATOS); si no basta, la detiene sin borrar nada. Sin nada que hacer,
# calla. Límites en GB: GUARD_DB_MAX_GB (2) y GUARD_FREE_MIN_GB (6). Nunca imprime secretos.
set -eu
set +x

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
PROJECT=${DEMO_PROJECT:-ticketera-demo}
DB_MAX_GB=${GUARD_DB_MAX_GB-2}
FREE_MIN_GB=${GUARD_FREE_MIN_GB-6}

log() {
  echo "$(date '+%Y-%m-%dT%H:%M:%S%z') guard: $1"
}

fail() {
  log "$1" >&2
  exit 1
}

is_number() {
  case "$1" in
    '' | *[!0-9]*) return 1 ;;
  esac
}

# Entero positivo sin ceros delante; con 6 cifras como mucho, la cuenta en KiB no desborda.
positive_integer() {
  is_number "$1" || return 1
  case "$1" in
    0*) return 1 ;;
  esac
  [ "${#1}" -le 6 ]
}

# Lista cerrada: nunca puede reiniciar ni detener otro proyecto. ticketera-f9 es el de los ensayos.
case "$PROJECT" in
  ticketera-demo | ticketera-f9) ;;
  *) fail "DEMO_PROJECT solo admite ticketera-demo o ticketera-f9; no se tocó nada." ;;
esac
positive_integer "$DB_MAX_GB" || fail "GUARD_DB_MAX_GB debe ser un entero positivo; no se tocó nada."
positive_integer "$FREE_MIN_GB" || fail "GUARD_FREE_MIN_GB debe ser un entero positivo; no se tocó nada."
DB_MAX_KB=$((DB_MAX_GB * 1048576))
FREE_MIN_KB=$((FREE_MIN_GB * 1048576))

# El mismo cerrojo que deploy.sh y reset.sh. Si está tomado, hay uno en curso y no se hace nada.
command -v flock >/dev/null 2>&1 || fail "falta flock."
exec 9<"$ROOT"
flock -n 9 || exit 0

# Contenedores de la demo, por la etiqueta exacta de su proyecto: no depende de .env ni de Compose.
containers() {
  docker ps -q --filter "label=com.docker.compose.project=$PROJECT" "$@"
}

# Espacio libre, en KiB, del disco donde Docker guarda sus datos.
free_kb() {
  data_dir=$(docker info --format '{{.DockerRootDir}}') || return 1
  [ -n "$data_dir" ] || return 1
  report=$(df -Pk "$data_dir") || return 1
  value=$(printf '%s\n' "$report" | awk 'NR == 2 { print $4 }')
  is_number "$value" && printf '%s\n' "$value"
}

# Tamaño, en KiB, del volumen de datos de PostgreSQL, medido desde su contenedor.
database_kb() {
  postgres=$(containers --filter label=com.docker.compose.service=postgres) || return 1
  [ -n "$postgres" ] || return 1
  # Con la base en marcha, `du` puede salir con error porque un archivo desapareció: vale su total.
  report=$(docker exec "$postgres" du -sk /var/lib/postgresql/data) || :
  value=$(printf '%s\n' "$report" | awk 'END { print $1 }')
  is_number "$value" && printf '%s\n' "$value"
}

# Para todo lo de la demo sin borrar nada. Incluye lo que no está en marcha, para que un reinicio del
# servidor no lo levante.
stop_demo() {
  log "$1; deteniendo la demo sin borrar nada"
  ids=$(containers -a) || fail "no se pudo consultar Docker; la demo NO se detuvo."
  # shellcheck disable=SC2086 # Un identificador por argumento.
  [ -z "$ids" ] || docker stop $ids >/dev/null || fail "no se pudo detener la demo."
  exit 1
}

# Una demo detenida no se toca: reiniciarla la reviviría.
running=$(containers) || fail "no se pudo consultar Docker; no se borró nada."
[ -n "$running" ] || exit 0

free=$(free_kb) || fail "no se pudo medir el espacio libre; no se borró nada."
reason=
[ "$free" -ge "$FREE_MIN_KB" ] || reason="quedan $((free / 1024)) MB libres (mínimo $FREE_MIN_GB GB)"
if database=$(database_kb); then
  [ "$database" -le "$DB_MAX_KB" ] ||
    reason="${reason:+$reason y }la base ocupa $((database / 1024)) MB (máximo $DB_MAX_GB GB)"
else
  [ -n "$reason" ] || fail "no se pudo medir la base de datos; no se borró nada."
fi
[ -n "$reason" ] || exit 0

log "$reason; reiniciando la demo"
# El reinicio hereda el descriptor 9 y con él el cerrojo.
DEMO_LOCK_HELD=1 DEMO_PROJECT="$PROJECT" sh "$ROOT/infra/prod/reset.sh" || stop_demo "el reinicio falló"

free=$(free_kb) || fail "no se pudo medir el espacio libre después de reiniciar."
[ "$free" -ge "$FREE_MIN_KB" ] || stop_demo "tras reiniciar quedan menos de $FREE_MIN_GB GB libres"
log "demo reiniciada"
