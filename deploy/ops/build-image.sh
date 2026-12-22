#!/usr/bin/env bash
# Build (and optionally push) the SoftoSites image, tagged with the git commit SHA. Never tags `latest`.
#   deploy/ops/build-image.sh            build ghcr.io/softochain/softosites:<sha12>
#   deploy/ops/build-image.sh --push     also push it and print the digest
# Env: IMAGE_REPO (default ghcr.io/softochain/softosites), CONTAINER_ENGINE (podman|docker, default: first found),
#      ALLOW_DIRTY=1 to build with uncommitted changes (the tag then gets a -dirty suffix and is never pushed).
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
repo="${IMAGE_REPO:-ghcr.io/softochain/softosites}"
engine="${CONTAINER_ENGINE:-}"
if [ -z "$engine" ]; then
  for c in podman docker; do command -v "$c" >/dev/null 2>&1 && engine="$c" && break; done
fi
[ -n "$engine" ] || { echo "ERROR: neither podman nor docker found" >&2; exit 1; }

push=0
case "${1:-}" in
  --push) push=1 ;;
  "") ;;
  *) echo "usage: $0 [--push]" >&2; exit 2 ;;
esac

sha="$(git -C "$root" rev-parse HEAD)"
tag="${sha:0:12}"
if [ -n "$(git -C "$root" status --porcelain)" ]; then
  [ "${ALLOW_DIRTY:-0}" = "1" ] || { echo "ERROR: uncommitted changes; commit them or set ALLOW_DIRTY=1 for a local-only build" >&2; exit 1; }
  [ "$push" = "0" ] || { echo "ERROR: refusing to push a dirty build" >&2; exit 1; }
  tag="$tag-dirty"
fi

echo "building $repo:$tag with $engine"
"$engine" build -f "$root/deploy/Containerfile.softosites" \
  --build-arg "GIT_SHA=$sha" --build-arg "BUILD_DATE=$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
  -t "$repo:$tag" "$root"

if [ "$push" = "1" ]; then
  "$engine" push "$repo:$tag"
  digest="$("$engine" inspect --format '{{index .RepoDigests 0}}' "$repo:$tag" 2>/dev/null || true)"
  echo "pushed $repo:$tag ${digest:+($digest)}"
fi
echo "image: $repo:$tag"
echo "deploy: SOFTOSITES_TAG=$tag  (pinned in deploy/compose.softosites.yml; see deploy/ops/README.md)"
