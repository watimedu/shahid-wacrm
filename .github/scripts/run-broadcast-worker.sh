#!/usr/bin/env bash
set -euo pipefail

: "${ACTIONS_ID_TOKEN_REQUEST_TOKEN:?GitHub OIDC token request token is missing}"
: "${ACTIONS_ID_TOKEN_REQUEST_URL:?GitHub OIDC token request URL is missing}"

DEFAULT_WORKER_URLS="https://headon-portal2.vercel.app/api/broadcasts/worker https://headon-portal1.vercel.app/api/broadcasts/worker"
RAW_URLS="${BROADCAST_WORKER_URLS:-${BROADCAST_WORKER_URL:-$DEFAULT_WORKER_URLS}}"

token="$({
  curl --fail --silent --show-error \
    --retry 2 --retry-connrefused --retry-max-time 25 --max-time 10 \
    --header "Authorization: bearer ${ACTIONS_ID_TOKEN_REQUEST_TOKEN}" \
    "${ACTIONS_ID_TOKEN_REQUEST_URL}&audience=shahid-broadcast-worker"
} | jq --raw-output '.value')"

test -n "${token}" && test "${token}" != "null"

IFS=$' \t\r\n,' read -r -a worker_urls <<< "${RAW_URLS}"

failed=0
any_active=0
now_epoch="$(date -u +%s)"
pkt_hour=$((10#$(TZ='Asia/Karachi' date +%H)))
if (( pkt_hour >= 7 && pkt_hour < 20 )); then
  idle_cap=300
else
  idle_cap=1800
fi
min_wait_sec="${idle_cap}"

for url in "${worker_urls[@]}"; do
  [[ -z "${url}" ]] && continue
  resp_file="$(mktemp)"
  if ! curl --fail-with-body --silent --show-error \
    --proto '=https' \
    --retry 2 --retry-connrefused --retry-max-time 135 --connect-timeout 10 \
    --max-time 110 \
    --header "Authorization: Bearer ${token}" \
    --output "${resp_file}" \
    "${url}"; then
    cat "${resp_file}" >&2 || true
    rm -f "${resp_file}"
    echo "::warning::Broadcast worker tick failed for ${url}" >&2
    failed=1
    any_active=1
    continue
  fi

  cat "${resp_file}"
  echo ""

  state="$(jq -r '.queueState // "active"' "${resp_file}" 2>/dev/null || echo 'active')"
  if [[ "${state}" != "sleeping" && "${state}" != "paused" ]]; then
    any_active=1
  else
    next_work_at="$(jq -r '.nextWorkAt // empty' "${resp_file}" 2>/dev/null || true)"
    if [[ -n "${next_work_at}" ]]; then
      next_epoch="$(date -u -d "${next_work_at}" +%s 2>/dev/null || echo '')"
      if [[ -n "${next_epoch}" ]]; then
        delta=$((next_epoch - now_epoch))
        if (( delta < 60 )); then
          delta=60
        fi
        if (( delta < min_wait_sec )); then
          min_wait_sec="${delta}"
        fi
      fi
    fi
  fi
  rm -f "${resp_file}"
done

if [[ -n "${BROADCAST_SLEEP_FILE:-}" ]]; then
  if (( any_active == 1 || failed == 1 )); then
    echo "60" > "${BROADCAST_SLEEP_FILE}"
  else
    if (( min_wait_sec < 60 )); then
      min_wait_sec=60
    elif (( min_wait_sec > idle_cap )); then
      min_wait_sec="${idle_cap}"
    fi
    echo "${min_wait_sec}" > "${BROADCAST_SLEEP_FILE}"
  fi
fi

exit "${failed}"
