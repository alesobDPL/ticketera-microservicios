#!/bin/sh
# Crea el .env de producción con un secreto aleatorio por variable. Se niega si ya existe.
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

refuse_existing() {
  if [ -e "$ENV_FILE" ] || [ -L "$ENV_FILE" ]; then
    fail "ya existe $ENV_FILE; no se toca."
  fi
}

refuse_existing
command -v openssl >/dev/null 2>&1 || fail "falta openssl."
trap 'rm -f "$TMP_FILE"' EXIT
trap 'exit 1' HUP INT TERM

# Hexadecimal: solo letras y números, como exigen las contraseñas que van dentro de una URL.
write_secret() {
  value=$(openssl rand -hex 32) || fail "openssl no pudo generar un secreto."
  [ "${#value}" -eq 64 ] || fail "openssl devolvió un secreto incompleto."
  printf '%s=%s\n' "$1" "$value"
}

{
  cat <<'EOF'
# Producción. Creado por infra/prod/create-env.sh. No se versiona.
COMPOSE_FILE=compose.yaml:compose.prod.yaml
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
