#!/usr/bin/env bash

# El entrypoint puede cargar este archivo con source.
(
  set -euo pipefail

  create_service_database() {
    local role="$1"
    local database="${role}_db"
    local password_variable="$2"

    DB_ROLE_PASSWORD="${!password_variable:?}" psql \
      --no-psqlrc \
      --set=ON_ERROR_STOP=1 \
      --username "$POSTGRES_USER" \
      --dbname postgres \
      --set=role="$role" \
      --set=database="$database" <<'SQL'
\getenv password DB_ROLE_PASSWORD
CREATE ROLE :"role" WITH LOGIN PASSWORD :'password';
CREATE DATABASE :"database" OWNER :"role";
REVOKE ALL ON DATABASE :"database" FROM PUBLIC;
SQL
  }

  create_service_database gateway GATEWAY_DB_PASSWORD
  create_service_database eventos EVENTOS_DB_PASSWORD
  create_service_database reservas RESERVAS_DB_PASSWORD
  create_service_database pagos PAGOS_DB_PASSWORD
  create_service_database entradas ENTRADAS_DB_PASSWORD
)
