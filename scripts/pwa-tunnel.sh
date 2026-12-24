#!/usr/bin/env bash
set -euo pipefail

PREVIEW_PORT="${PREVIEW_PORT:-4173}"
API_PORT="${API_PORT:-3001}"
TWIN_PORT="${TWIN_PORT:-3002}"
NGROK_URL="${NGROK_URL:-}"
TUNNEL_LOG="$(mktemp -t tuke-ngrok-XXXXXX.log)"

TWIN_PID=""
API_PID=""
WEB_PID=""
TUNNEL_PID=""

cleanup() {
  echo ""
  echo "Shutting down..."
  for pid in "$WEB_PID" "$API_PID" "$TWIN_PID" "$TUNNEL_PID"; do
    if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null || true
    fi
  done
  wait 2>/dev/null || true
  rm -f "$TUNNEL_LOG"
}
trap cleanup EXIT INT TERM

if ! command -v curl >/dev/null 2>&1; then
  echo "Error: curl is not installed."
  exit 1
fi

if ! command -v ngrok >/dev/null 2>&1; then
  echo "Error: ngrok is not installed."
  echo "Install it from: https://ngrok.com/download"
  exit 1
fi

wait_for_url() {
  local name="$1"
  local url="$2"
  local pid="$3"
  local max_attempts="${4:-60}"
  local sleep_seconds="${5:-0.5}"
  local log_file="${6:-}"
  local attempt

  for attempt in $(seq 1 "$max_attempts"); do
    if [[ -n "$pid" ]] && ! kill -0 "$pid" 2>/dev/null; then
      echo "Error: ${name} exited unexpectedly while waiting for ${url}."
      if [[ -n "$log_file" ]] && [[ -f "$log_file" ]]; then
        cat "$log_file"
      fi
      return 1
    fi
    if curl -fsS --max-time 5 -H "ngrok-skip-browser-warning: true" "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$sleep_seconds"
  done

  echo "Error: timed out waiting for ${name} at ${url}."
  if [[ -n "$log_file" ]] && [[ -f "$log_file" ]]; then
    cat "$log_file"
  fi
  return 1
}

echo "==> Starting backing services (db, cache, lgtm, alloy)..."
docker compose -f compose.services.yaml up -d --wait

NGROK_ARGS=(http "http://127.0.0.1:${PREVIEW_PORT}" --log=stdout --log-format=logfmt)
if [[ -n "$NGROK_URL" ]]; then
  NGROK_ARGS+=(--url "$NGROK_URL")
fi

echo "==> Starting ngrok tunnel on http://127.0.0.1:${PREVIEW_PORT}..."
ngrok "${NGROK_ARGS[@]}" >"$TUNNEL_LOG" 2>&1 &
TUNNEL_PID=$!

TUNNEL_URL=""
for _ in $(seq 1 60); do
  if ! kill -0 "$TUNNEL_PID" 2>/dev/null; then
    echo "Error: ngrok exited unexpectedly:"
    cat "$TUNNEL_LOG"
    exit 1
  fi
  TUNNEL_URL="$(sed -nE 's/.*msg="started tunnel".* url="?([^" ]+)"?.*/\1/p' "$TUNNEL_LOG" | head -n 1 || true)"
  if [[ -n "$TUNNEL_URL" ]]; then
    break
  fi
  sleep 0.5
done

if [[ -z "$TUNNEL_URL" ]]; then
  echo "Error: timed out waiting for ngrok URL. Log:"
  cat "$TUNNEL_LOG"
  exit 1
fi

echo "==> Tunnel URL: ${TUNNEL_URL}"
echo "==> Building PWA with VITE_API_URL=${TUNNEL_URL}..."
VITE_API_URL="$TUNNEL_URL" \
VITE_FARO_URL="${TUNNEL_URL}/faro/collect" \
  pnpm build

echo "==> Starting Together digital twin on port ${TWIN_PORT}..."
PORT="$TWIN_PORT" \
AIMOCK_BASE_URL="http://localhost:4010" \
OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318" \
OTEL_TRACES_EXPORTER="otlp" \
OTEL_METRICS_EXPORTER="otlp" \
OTEL_LOGS_EXPORTER="otlp" \
  pnpm --filter @tuke/service-together-twin start &
TWIN_PID=$!

echo "==> Starting API on port ${API_PORT} (loads services/api/.env.dev; defaults to Together.ai)..."
PORT="$API_PORT" \
DATABASE_URL="postgres://tuke:tuke@localhost:5432/tuke" \
REDIS_URL="redis://localhost:6379" \
DEFAULT_ASSISTANT_PROVIDER="together" \
TOGETHER_TWIN_URL="http://localhost:${TWIN_PORT}/v1" \
OTEL_EXPORTER_OTLP_ENDPOINT="http://localhost:4318" \
OTEL_TRACES_EXPORTER="otlp" \
OTEL_METRICS_EXPORTER="otlp" \
OTEL_LOGS_EXPORTER="otlp" \
  pnpm --filter @tuke/service-api exec node --env-file-if-exists=.env.dev src/main.ts &
API_PID=$!

echo "==> Starting Vite preview server on port ${PREVIEW_PORT}..."
API_PROXY_TARGET="http://127.0.0.1:${API_PORT}" \
  pnpm --filter @tuke/app-web preview --host 127.0.0.1 --port "$PREVIEW_PORT" --strictPort &
WEB_PID=$!

echo "==> Waiting for local services to be ready..."
wait_for_url "Together digital twin" "http://127.0.0.1:${TWIN_PORT}/.well-known/ready" "$TWIN_PID" 60 0.5
wait_for_url "API" "http://127.0.0.1:${API_PORT}/.well-known/ready" "$API_PID" 60 0.5
wait_for_url "Vite preview" "http://127.0.0.1:${PREVIEW_PORT}/" "$WEB_PID" 60 0.5

echo "==> Waiting for ngrok tunnel DNS and HTTPS routing (${TUNNEL_URL})..."
wait_for_url "ngrok tunnel" "${TUNNEL_URL}/.well-known/ready" "$TUNNEL_PID" 90 1 "$TUNNEL_LOG"
wait_for_url "ngrok tunnel PWA" "${TUNNEL_URL}/" "$TUNNEL_PID" 30 1 "$TUNNEL_LOG"

echo ""
echo "================================================================"
echo "  tuke PWA is live at: ${TUNNEL_URL}"
echo "  Scan this QR code with your phone to open & install:"
echo "================================================================"
echo ""
if command -v qrencode >/dev/null 2>&1; then
  qrencode -t ansiutf8 "$TUNNEL_URL"
else
  printf '%s' "$TUNNEL_URL" | pnpm dlx qrcode-terminal
fi
echo ""
echo "  Press Ctrl+C to stop the preview server, API, and tunnel."
echo ""

wait -n "$TWIN_PID" "$API_PID" "$WEB_PID" "$TUNNEL_PID"
