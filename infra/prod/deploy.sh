#!/bin/sh
# Publica el commit actual: comprueba la configuración, construye sus imágenes si faltan y reinicia.
# El reinicio BORRA los datos. Volver atrás: git checkout <commit anterior> y deploy.sh.
# Nunca imprime secretos.
set -eu
set +x
umask 077

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
ENV_FILE="$ROOT/.env"
PROJECT=${DEMO_PROJECT:-ticketera-demo}

fail() {
  echo "deploy: $1" >&2
  exit 1
}

. "$ROOT/infra/prod/common.sh"

case "$PROJECT" in
  ticketera-demo | ticketera-f9) ;;
  *) fail "DEMO_PROJECT solo admite ticketera-demo o ticketera-f9." ;;
esac

# El mismo cerrojo que reset.sh, tomado desde antes de construir.
exec 9<"$ROOT"
flock -n 9 || fail "hay otro reinicio o despliegue en curso."

[ -f "$ENV_FILE" ] || fail "falta .env; créelo con infra/prod/create-env.sh."
read_web_local_port "$ENV_FILE" ||
  fail "WEB_LOCAL_PORT en .env no es un puerto (WEB_LOCAL_PORT=3200, sin comillas ni espacios); no se publica."

changes=$(git -C "$ROOT" status --porcelain) || fail "no se pudo leer el estado de Git."
[ -z "$changes" ] || fail "el árbol de Git tiene cambios sin commit; no se publica."
RELEASE=$(git -C "$ROOT" rev-parse --short=12 HEAD) || fail "no se pudo leer el commit."
export RELEASE

export COMPOSE_PROFILES=

echo "deploy: comprobando la configuración de $RELEASE"
# La salida de `config` lleva los secretos y solo viaja por la tubería. Su error puede copiar una línea
# de .env: tampoco se muestra.
config=$(compose config --format json 2>/dev/null) ||
  fail "la configuración de Compose no es válida; revise .env y los archivos de Compose."
printf '%s' "$config" |
  docker run --rm -i --network none -v "$ROOT/infra/prod:/check:ro" node:22-alpine \
    node /check/check-config.mjs || fail "la configuración no pasó la comprobación."
unset config

images=$(compose config --images 2>/dev/null) || fail "no se pudo leer la lista de imágenes."
missing=
for image in $images; do
  case "$image" in
    ticketera-demo/*) docker image inspect "$image" >/dev/null 2>&1 || missing=1 ;;
  esac
done
if [ -n "$missing" ]; then
  echo "deploy: construyendo las imágenes de $RELEASE"
  compose build || fail "la construcción falló; sigue publicada la versión anterior."
fi

# Se anota solo con las imágenes listas: si no, el reinicio nocturno buscaría unas que no existen.
TMP_FILE="$ENV_FILE.tmp.$$"
trap 'rm -f "$TMP_FILE"' EXIT
trap 'exit 1' HUP INT TERM
# awk cierra la última línea aunque venga sin salto; si no, RELEASE quedaría pegado a ella.
awk '!/^RELEASE=/' "$ENV_FILE" >"$TMP_FILE"
printf 'RELEASE=%s\n' "$RELEASE" >>"$TMP_FILE"
mv "$TMP_FILE" "$ENV_FILE"

# `exec` conserva el descriptor 9 y con él el cerrojo.
DEMO_LOCK_HELD=1 DEMO_PROJECT="$PROJECT" exec sh "$ROOT/infra/prod/reset.sh"
