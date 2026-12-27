#!/bin/sh
# Crea el .env de producción con un secreto aleatorio por variable. Se niega si ya existe.
# Con un proxy que ya ocupa los puertos 80 y 443: WEB_LOCAL_PORT=3200 sh infra/prod/create-env.sh
# Nunca imprime secretos.
set -eu
set +x
umask 077

ROOT=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
ENV_FILE="$ROOT/.env"
TMP_FILE="$ENV_FILE.tmp.$$"

fail() {
  echo "create-env: $1" >&2
  exit 1
}

. "$ROOT/infra/prod/common.sh"

refuse_existing() {
  if [ -e "$ENV_FILE" ] || [ -L "$ENV_FILE" ]; then
    fail "ya existe $ENV_FILE; no se toca."
  fi
}

refuse_existing
command -v openssl >/dev/null 2>&1 || fail "falta openssl."

# El archivo del puerto local va también en COMPOSE_FILE: un `docker compose` a mano no lo quita.
compose_files=compose.yaml:compose.prod.yaml
if [ -n "${WEB_LOCAL_PORT+x}" ]; then
  valid_port "$WEB_LOCAL_PORT" || fail "WEB_LOCAL_PORT no es un puerto válido (1 a 65535); no se creó .env."
  compose_files=$compose_files:compose.host-proxy.yaml
fi

trap 'rm -f "$TMP_FILE"' EXIT
trap 'exit 1' HUP INT TERM

# Hexadecimal: solo letras y números, como exigen las contraseñas que van dentro de una URL.
write_secret() {
  value=$(openssl rand -hex 32) || fail "openssl no pudo generar un secreto."
  [ "${#value}" -eq 64 ] || fail "openssl devolvió un secreto incompleto."
  printf '%s=%s\n' "$1" "$value"
}

{
  echo '# Producción. Creado por infra/prod/create-env.sh. No se versiona.'
  printf 'COMPOSE_FILE=%s\n' "$compose_files"
  if [ -n "${WEB_LOCAL_PORT+x}" ]; then
    echo '# Puerto en 127.0.0.1 al que apunta el proxy que ya existe en el servidor.'
    printf 'WEB_LOCAL_PORT=%s\n' "$WEB_LOCAL_PORT"
  fi
  cat <<'EOF'
# Lo escribe infra/prod/deploy.sh con el commit publicado.
RELEASE=sin-publicar
LOG_LEVEL=info
EVENTOS_TIMEOUT_MS=2000
RABBITMQ_USER=ticketera
# En producción no hay usuarios fijos ni de carga.
FIXED_USER_1_PASSWORD=
FIXED_USER_2_PASSWORD=
LOAD_USERS_PASSWORD=
EOF
  for name in \
    POSTGRES_SUPERUSER_PASSWORD \
    GATEWAY_DB_PASSWORD EVENTOS_DB_PASSWORD RESERVAS_DB_PASSWORD PAGOS_DB_PASSWORD ENTRADAS_DB_PASSWORD \
    RABBITMQ_PASSWORD \
    GATEWAY_MQ_PASSWORD EVENTOS_MQ_PASSWORD RESERVAS_MQ_PASSWORD PAGOS_MQ_PASSWORD ENTRADAS_MQ_PASSWORD \
    PASARELA_MQ_PASSWORD \
    JWT_SECRET TICKET_HMAC_SECRET; do
    write_secret "$name"
  done
} >"$TMP_FILE"

# `ln` falla si el destino ya existe: nunca pisa un .env creado entretanto.
refuse_existing
ln "$TMP_FILE" "$ENV_FILE" || fail "no se pudo crear $ENV_FILE."
echo "create-env: creado $ENV_FILE con permisos 600."
