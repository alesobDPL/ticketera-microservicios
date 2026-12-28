# Lo que comparten create-env.sh, deploy.sh y reset.sh. Se carga con `.`, no se ejecuta.

# Puerto de 1 a 65535: solo cifras y sin ceros delante.
valid_port() {
  case "$1" in
    '' | 0* | *[!0-9]*) return 1 ;;
  esac
  [ "${#1}" -le 5 ] && [ "$1" -le 65535 ]
}

# Deja WEB_LOCAL_PORT con lo que diga el .env recibido, o sin definir si no lo nombra: manda .env, no el
# entorno. Devuelve 1 si lo nombra de una forma que no sea exactamente WEB_LOCAL_PORT=<puerto>; así un
# error de escritura no publica la demo sin el puerto que espera el proxy.
read_web_local_port() {
  unset WEB_LOCAL_PORT
  # Como en Compose, vale la última.
  port_line=$(grep -E '^[[:space:]]*(export[[:space:]]+)?WEB_LOCAL_PORT([[:space:]]*[=:]|[[:space:]]*$)' "$1" |
    tail -n 1)
  [ -n "$port_line" ] || return 0
  port=${port_line#WEB_LOCAL_PORT=}
  [ "$port" != "$port_line" ] && valid_port "$port" || return 1
  export WEB_LOCAL_PORT="$port"
}

# Compose de producción, con proyecto y archivos explícitos: no depende de la carpeta ni de COMPOSE_FILE.
# Usa ROOT, PROJECT y WEB_LOCAL_PORT.
compose() {
  if [ -n "${WEB_LOCAL_PORT:-}" ]; then
    set -- -f "$ROOT/compose.host-proxy.yaml" "$@"
  fi
  docker compose -p "$PROJECT" --project-directory "$ROOT" --env-file "$ROOT/.env" \
    -f "$ROOT/compose.yaml" -f "$ROOT/compose.prod.yaml" "$@"
}

# Deja en MISSING_IMAGES las imágenes de la pila que no están en este equipo, separadas por espacios.
# Devuelve 1 si no pudo leer la lista. Usa compose.
find_missing_images() {
  MISSING_IMAGES=
  images=$(compose config --images 2>/dev/null) || return 1
  [ -n "$images" ] || return 1
  for image in $images; do
    docker image inspect "$image" >/dev/null 2>&1 || MISSING_IMAGES="${MISSING_IMAGES:+$MISSING_IMAGES }$image"
  done
}
