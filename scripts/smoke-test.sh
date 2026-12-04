#!/usr/bin/env bash
# Checks that a deployed site serves exactly the files in www/dist, byte for
# byte, with the right MIME types and cache headers: the content-hashed files
# under /assets/ are immutable and index.html is revalidated on every visit.
#   scripts/smoke-test.sh [base-url]   (default: https://number-spirals.zeger.app)
set -euo pipefail

base=${1:-https://number-spirals.zeger.app}
base=${base%/}
cd "$(dirname "$0")/../www/dist"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
failures=0

fail() {
  echo "FAIL $*" >&2
  failures=$((failures + 1))
}

# fetch <path> <content type pattern> <cache-control pattern>; leaves the body
# in $tmp.
fetch() {
  local url status type cache
  url="$base/$1?smoke=$(date +%s)"
  IFS='|' read -r status type cache < <(curl --silent --show-error --location \
    --retry 5 --retry-delay 3 --retry-all-errors --output "$tmp" \
    --write-out '%{http_code}|%{content_type}|%header{cache-control}\n' "$url")
  if [[ "$status" != 200 || ! "$type" =~ ^($2)(;|$) ]]; then
    fail "/$1: HTTP $status, content type '$type' (expected $2)"
    return 1
  fi
  if [[ ! "$cache" =~ $3 ]]; then
    fail "/$1: Cache-Control '$cache' (expected $3)"
    return 1
  fi
}

# _headers configures Pages and is not served itself.
mapfile -t files < <(find . -type f ! -name _headers -printf '%P\n' | sort)
for file in "${files[@]}"; do
  case $file in
    index.html) path='' type=text/html ;;
    *.wasm) path=$file type=application/wasm ;;
    *.js) path=$file type='(text|application)/javascript' ;;
    *) path=$file type='.+' ;;
  esac
  case $file in
    assets/*) cache='immutable' ;;
    *) cache='max-age=0([^0-9]|$)|no-cache|no-store' ;;
  esac
  fetch "$path" "$type" "$cache" || continue
  if cmp --silent "$tmp" "$file"; then
    echo "ok   /$path"
  else
    fail "/$path: differs from www/dist/$file"
  fi
done

if ((failures)); then
  echo "$failures check(s) failed for $base" >&2
  exit 1
fi
echo "All checks passed for $base"
