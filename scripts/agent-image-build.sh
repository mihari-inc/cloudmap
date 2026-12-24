#!/bin/sh
# SPDX-License-Identifier: MIT
#
# Builds the agent image from this checkout, tagged and labelled with the
# version of the CLI it holds and the commit it was built from:
#
#   sh scripts/agent-image-build.sh                 # ghcr.io/mihari-inc/cloudmap:<version>
#   sh scripts/agent-image-build.sh cloudmap-agent:ci
#   sh scripts/agent-image-build.sh --version       # prints the version, builds nothing
#
# It pushes nothing. The tag of a published image is the version of
# `@mihari/cloudmap-cli`, so the version is read here, once, for every caller:
# a laptop, the CI job and the release job. POSIX sh, no Node: the `docker` CI
# image has neither bash nor node.
set -eu

cd "$(dirname "$0")/.."
VERSION="$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' packages/cli/package.json | head -n 1)"
[ -n "$VERSION" ] || { echo "no version in packages/cli/package.json" >&2; exit 1; }
if [ "${1:-}" = "--version" ]; then
  printf '%s\n' "$VERSION"
  exit 0
fi
IMAGE="${1:-ghcr.io/mihari-inc/cloudmap:$VERSION}"
# The commit, when there is a repository to ask; a CI sets it for a checkout
# that has none.
REVISION="${REVISION:-$(git rev-parse HEAD 2> /dev/null || echo unknown)}"

docker build -f Dockerfile.agent --build-arg "VERSION=$VERSION" --build-arg "REVISION=$REVISION" -t "$IMAGE" .
printf 'built %s (cli %s, revision %s)\n' "$IMAGE" "$VERSION" "$REVISION"
