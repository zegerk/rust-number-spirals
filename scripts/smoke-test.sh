#!/usr/bin/env bash
# Checks that a deployed site serves exactly the files in www/dist, byte for
# byte, with the right MIME types.
#   scripts/smoke-test.sh [base-url]   (default: https://number-spirals.zeger.app)
set -euo pipefail

base=${1:-https://number-spirals.zeger.app}
base=${base%/}
cd "$(dirname "$0")/../www/dist"

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
failures=0

# fetch <path> <content type pattern>; leaves the body in $tmp.
fetch() {
  local url status type
  url="$base/$1?smoke=$(date +%s)"
  read -r status type < <(curl --silent --show-error --location \
    --retry 5 --retry-delay 3 --retry-all-errors \
    --output "$tmp" --write-out '%{http_code} %{content_type}\n' "$url")
  if [[ "$status" != 200 || ! "$type" =~ ^($2)(;|$) ]]; then
    echo "FAIL /$1: HTTP $status, content type '$type' (expected $2)" >&2
    failures=$((failures + 1))
    return 1
  fi
}

for file in index.html *.js *.wasm; do
  case $file in
    index.html) path='' type=text/html ;;
    *.wasm) path=$file type=application/wasm ;;
    *) path=$file type='(text|application)/javascript' ;;
  esac
  fetch "$path" "$type" || continue
  if cmp --silent "$tmp" "$file"; then
    echo "ok   /$path"
  else
    echo "FAIL /$path: differs from www/dist/$file" >&2
    failures=$((failures + 1))
  fi
done

if ((failures)); then
  echo "$failures check(s) failed for $base" >&2
  exit 1
fi
echo "All checks passed for $base"
