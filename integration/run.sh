#!/bin/sh
# Packs every package as npm would, and tests them against the published images of ThorMail.
# Needs Docker and pnpm. THORMAIL_VERSION picks the images (default: 2). See docs/guides/testing/integration-tests.md.
set -eu
cd "$(dirname "$0")/.."
root="$PWD"

pnpm build
rm -rf integration/.packs
mkdir -p integration/.packs
for folder in Adapters/thormail-adapter-* Clients/js/thormail; do
    (cd "$folder" && pnpm pack --pack-destination "$root/integration/.packs" >/dev/null)
done

trap 'docker compose -f integration/docker-compose.yml down --volumes --remove-orphans >/dev/null 2>&1' EXIT
docker compose -f integration/docker-compose.yml up --build --abort-on-container-exit --exit-code-from tests tests
