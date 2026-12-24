# SPDX-License-Identifier: MIT
#
# The agent image the Fargate task runs.
#
# Build it from the `deploy/` directory, so the shared bootstrap is in context:
#   docker build -f aws-ecs/Dockerfile -t <registry>/cloudmap-agent:<version> .
#
# WHY THE CUSTOMER BUILDS IT. A Fargate task pulling from a vendor's registry is
# a standing, unreviewable dependency on that vendor's release process. The three
# versions below are the only inputs, every one of them is a pin, and the result
# is an image the customer's own scanner has seen before anything runs.

ARG NODE_IMAGE=node:22-alpine

FROM ${NODE_IMAGE} AS build

ARG CLOUDMAP_CLI_VERSION=0.1.0
ARG CLOUDMAP_AWS_VERSION=0.1.0
ARG AWS_SDK_VERSION=3.744.0

WORKDIR /opt/cloudmap

# `--ignore-scripts`: nothing in this tree needs a lifecycle script, and an image
# build must not run one. npm verifies every tarball against the registry's
# published integrity as it installs.
RUN npm install --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error \
      "@mihari/cloudmap-cli@${CLOUDMAP_CLI_VERSION}" \
      "@mihari/cloudmap-aws@${CLOUDMAP_AWS_VERSION}" \
      "@aws-sdk/client-secrets-manager@${AWS_SDK_VERSION}"

# The same file the Lambda bundle uses as its handler; here it is the entrypoint.
COPY bootstrap/index.mjs ./index.mjs

FROM ${NODE_IMAGE}

# The agent reads inventory and writes one secret. It has no reason to be root,
# and no reason to be able to write anywhere in the image.
RUN addgroup -S cloudmap && adduser -S -G cloudmap cloudmap

WORKDIR /opt/cloudmap
COPY --from=build --chown=root:root /opt/cloudmap /opt/cloudmap

USER cloudmap
ENV NODE_ENV=production

# No CMD arguments: every knob is an environment variable the task definition
# sets, so nothing about a run is decided by an image tag.
ENTRYPOINT ["node", "/opt/cloudmap/index.mjs"]
