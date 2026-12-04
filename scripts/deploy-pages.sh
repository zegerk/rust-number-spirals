#!/usr/bin/env bash
# Uploads www/dist to the Cloudflare Pages project behind
# https://number-spirals.zeger.app. The current Git branch picks the target:
# main is production, any other branch becomes a preview deployment.
#
# Credentials come from the environment or from a .env file in the repository
# root (gitignored):
#   CLOUDFLARE_API_TOKEN   API token with Account > Cloudflare Pages > Edit,
#                          limited to the zeger.nl account
#   CLOUDFLARE_ACCOUNT_ID  optional; if set it must be the zeger.nl account
set -euo pipefail

readonly account_id=0e503f73d632047f3598a7ffb729c7a2 # zeger.nl
readonly project=number-spirals
readonly wrangler=wrangler@4.171.0

cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  set -a
  # shellcheck source=/dev/null
  source .env
  set +a
fi

fail() {
  echo "deploy: $*" >&2
  exit 1
}

# Without a token, Wrangler falls back to its global OAuth login, which may
# belong to a different Cloudflare account.
[[ -n "${CLOUDFLARE_API_TOKEN:-}" ]] ||
  fail "CLOUDFLARE_API_TOKEN is not set (see README, Deploy)."
[[ "${CLOUDFLARE_ACCOUNT_ID:-$account_id}" == "$account_id" ]] ||
  fail "CLOUDFLARE_ACCOUNT_ID is not the zeger.nl account ($account_id)."
export CLOUDFLARE_ACCOUNT_ID=$account_id

for file in index.html _headers; do
  [[ -f www/dist/$file ]] || fail "www/dist/$file is missing; build first."
done
for pattern in 'assets/bootstrap.*.js' 'assets/*.wasm'; do
  compgen -G "www/dist/$pattern" >/dev/null || fail "www/dist has no $pattern; build first."
done

branch=$(git branch --show-current)
[[ -n "$branch" ]] || fail "HEAD is detached; check out a branch."
dirty=false
[[ -z "$(git status --porcelain)" ]] || dirty=true

npx --yes "$wrangler" pages deploy www/dist \
  --project-name "$project" \
  --branch "$branch" \
  --commit-hash "$(git rev-parse HEAD)" \
  --commit-message "$(git log -1 --format=%s)" \
  --commit-dirty="$dirty"
