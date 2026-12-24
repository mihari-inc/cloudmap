#!/bin/sh
# SPDX-License-Identifier: MIT
#
# What the agent image promises the chart that runs it, checked on a built image:
#
#   sh scripts/agent-image-test.sh <image>          # e.g. cloudmap-agent:ci
#
# The mihari-collector chart starts the image as `cloudmap agent --source k8s`
# under uid 65532, a read-only root filesystem, every capability dropped and no
# privilege escalation, with one writable volume at /var/lib/cloudmap. Every
# run below is made under those constraints, so a check that passes here passes
# in the pod. POSIX sh: it runs in the `docker` CI image as well as on a laptop.
set -eu

IMAGE="${1:?usage: agent-image-test.sh <image>}"
# The plan's budget for the image (06-TASK-LIST P2-PKG-4).
MAX_BYTES=$((250 * 1024 * 1024))
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

failures=0
pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; failures=$((failures + 1)); }

# The pod's security context, and its one writable path.
as_pod() {
  docker run --rm --read-only --user 65532:65532 --cap-drop ALL \
    --security-opt no-new-privileges --network none \
    --tmpfs /var/lib/cloudmap:rw,uid=65532,gid=65532,mode=0700 \
    -e CLOUDMAP_CONFIG_DIR=/var/lib/cloudmap/config "$@"
}

# 1. The command the chart names exists and the CLI answers under it.
if as_pod "$IMAGE" cloudmap doctor > "$WORK/doctor" 2>&1; then
  pass "cloudmap doctor exits 0 as the pod runs it"
else
  fail "cloudmap doctor: $(tail -n 3 "$WORK/doctor" | tr '\n' ' ')"
fi

# 2. The Kubernetes provider is in the image, and no cloud provider is.
if grep -Eq '@mihari/cloudmap-k8s +installed' "$WORK/doctor"; then
  pass "the Kubernetes provider is installed"
else
  fail "doctor does not report @mihari/cloudmap-k8s as installed"
fi
if as_pod --entrypoint /nodejs/bin/node "$IMAGE" -e '
  const { readdirSync } = require("node:fs");
  const store = readdirSync("/opt/cloudmap/node_modules/.pnpm");
  const held = ["@mihari+cloudmap@", "@mihari+cloudmap-cli@", "@mihari+cloudmap-k8s@"];
  const extra = store.filter((name) => name.startsWith("@mihari+") && !held.some((prefix) => name.startsWith(prefix)));
  const sdk = store.filter((name) => /^@(aws-sdk|azure|google-cloud)\+/.test(name));
  if (extra.length + sdk.length > 0) { console.error(extra.concat(sdk).join(" ")); process.exit(1); }
' > "$WORK/providers" 2>&1; then
  pass "no cloud provider package and no cloud SDK"
else
  fail "unexpected packages: $(cat "$WORK/providers")"
fi

# 2b. Nothing in the tree is built for one CPU, whatever its name: the same
#     layer is published for every platform, and a scanner finds no binary.
if as_pod --entrypoint /nodejs/bin/node "$IMAGE" -e '
  const { closeSync, lstatSync, openSync, readSync, readdirSync, realpathSync } = require("node:fs");
  const MAGIC = ["7f454c46", "cffaedfe", "cafebabe", "4d5a9000"]; // ELF, Mach-O, universal, PE
  const native = [];
  for (const name of readdirSync("/opt/cloudmap", { recursive: true })) {
    const path = "/opt/cloudmap/" + name;
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) {
      // A link that leaves the tree points at nothing the image holds.
      let target = "";
      try { target = realpathSync(path); } catch { /* dangling */ }
      if (!target.startsWith("/opt/cloudmap/")) native.push("stray link " + name);
      continue;
    }
    if (!stat.isFile()) continue;
    const head = Buffer.alloc(4);
    const file = openSync(path, "r");
    readSync(file, head, 0, 4, 0);
    closeSync(file);
    if (MAGIC.includes(head.toString("hex")) || /\.(node|bare|so|dylib|dll)$/.test(path)) native.push(name);
  }
  if (native.length > 0) { console.error(native.length + ": " + native.slice(0, 3).join(" ")); process.exit(1); }
' > "$WORK/native" 2>&1; then
  pass "no native binary in the tree, and no link out of it"
else
  fail "native binaries or stray links: $(cat "$WORK/native")"
fi

# 2c. It holds what an agent in a cluster needs and nothing it never uses: no
#     deployment templates for another cloud, and the legal files at one path.
if as_pod --entrypoint /nodejs/bin/node "$IMAGE" -e '
  const { existsSync, realpathSync } = require("node:fs");
  const cli = realpathSync("/opt/cloudmap/node_modules/@mihari/cloudmap-cli");
  const missing = ["LICENSE", "NOTICE", "THIRD_PARTY_LICENSES.md"].filter((name) => !existsSync("/opt/cloudmap/" + name));
  if (existsSync(cli + "/deploy")) { console.error("deploy/ is in the image"); process.exit(1); }
  if (missing.length > 0) { console.error("missing " + missing.join(" ")); process.exit(1); }
' > "$WORK/contents" 2>&1; then
  pass "no deployment templates, and the legal files are at /opt/cloudmap"
else
  fail "contents: $(cat "$WORK/contents")"
fi

# 3. The CLI and the provider share ONE engine: two copies would each have their
#    own error classes and registries, and a provider error would not be one the
#    CLI recognises.
if as_pod --entrypoint /nodejs/bin/node "$IMAGE" -e '
  const { createRequire } = require("node:module");
  const { realpathSync } = require("node:fs");
  const held = "/opt/cloudmap/node_modules/@mihari/";
  const from = (name) => realpathSync(createRequire(realpathSync(held + name) + "/package.json").resolve("@mihari/cloudmap"));
  const cli = from("cloudmap-cli");
  const provider = from("cloudmap-k8s");
  if (cli !== provider) { console.error(cli + " != " + provider); process.exit(1); }
' > "$WORK/engine" 2>&1; then
  pass "the CLI and the provider resolve one engine"
else
  fail "two engines: $(cat "$WORK/engine")"
fi

# 4. It prints the policy the chart's ClusterRole is checked against.
if as_pod "$IMAGE" cloudmap policy k8s 2> /dev/null | grep -q 'selfsubjectrulesreviews'; then
  pass "cloudmap policy k8s prints the ClusterRole"
else
  fail "cloudmap policy k8s does not print the ClusterRole"
fi

# 5. The agent starts the way the chart starts it: it writes its key in the one
#    writable path, prints the fingerprint to approve and reaches discovery,
#    where this run stops for want of a cluster (it has no network), never for
#    want of a place to write.
set +e
as_pod -e MIHARI_SOURCE_TOKEN=mih_ingest_test -e CLOUDMAP_INGEST_URL=http://127.0.0.1:9/v1/ingest/cloudmap \
  "$IMAGE" cloudmap agent --source k8s --token-env MIHARI_SOURCE_TOKEN \
  --key-file /var/lib/cloudmap/agent.key --once > "$WORK/agent" 2>&1
agent_status=$?
set -e
if grep -q '^Fingerprint: ' "$WORK/agent" && ! grep -Eqi 'EROFS|read-only file system|EACCES' "$WORK/agent"; then
  pass "the agent writes its key under /var/lib/cloudmap and prints its fingerprint"
else
  fail "agent start: $(tail -n 4 "$WORK/agent" | tr '\n' ' ')"
fi
# 125 and above are docker's own failures, not the agent's exit.
if [ "$agent_status" -lt 125 ] && grep -q 'discovering kubernetes cluster via @mihari/cloudmap-k8s' "$WORK/agent"; then
  pass "the agent reaches discovery through the Kubernetes provider (exit $agent_status)"
else
  fail "the agent did not reach discovery (exit $agent_status): $(tail -n 2 "$WORK/agent" | tr '\n' ' ')"
fi

# 5b. A stop is obeyed. The agent is PID 1: without a handler the kernel would
#     ignore the signal and the pod would wait out its grace period.
stopping="$(as_pod -d -e MIHARI_SOURCE_TOKEN=mih_ingest_test -e CLOUDMAP_INGEST_URL=http://127.0.0.1:9/v1/ingest/cloudmap \
  "$IMAGE" cloudmap agent --source k8s --token-env MIHARI_SOURCE_TOKEN --key-file /var/lib/cloudmap/agent.key 2> /dev/null || true)"
if [ -n "$stopping" ]; then
  sleep 3
  before="$(date +%s)"
  docker stop -t 20 "$stopping" > /dev/null 2>&1 || true
  took=$(($(date +%s) - before))
  if [ "$took" -lt 10 ]; then pass "the agent stops when asked (${took}s)"; else fail "the agent took ${took}s to stop: it ignored the signal"; fi
else
  fail "the agent did not start for the stop check"
fi

# 5c. The default command prints the usage, so a bare `docker run <image>` says
#     what the image is.
if docker run --rm --network none "$IMAGE" 2>&1 | grep -q 'agent'; then
  pass "the default command prints the usage"
else
  fail "the default command does not print the usage"
fi

# 6. Non-root by default, nothing it could rewrite, and nothing to break out with.
user="$(docker image inspect --format '{{.Config.User}}' "$IMAGE")"
case "$user" in
  65532 | 65532:65532 | nonroot | nonroot:nonroot) pass "runs as the non-root user by default ($user)" ;;
  *) fail "default user is '$user', expected 65532" ;;
esac
# Without --read-only on purpose: the file modes are what is under test.
if docker run --rm --network none --user 65532:65532 --entrypoint /nodejs/bin/node "$IMAGE" -e '
  const { accessSync, constants, readdirSync, lstatSync } = require("node:fs");
  const loose = [];
  for (const path of ["/usr/local/bin/cloudmap", "/opt/cloudmap", ...readdirSync("/opt/cloudmap", { recursive: true }).map((name) => "/opt/cloudmap/" + name)]) {
    const stat = lstatSync(path);
    if (stat.isSymbolicLink()) continue;
    let writable = true;
    try { accessSync(path, constants.W_OK); } catch { writable = false; }
    if (stat.uid === 65532 || writable) loose.push(path);
  }
  if (loose.length > 0) { console.error(loose.length + ": " + loose.slice(0, 3).join(" ")); process.exit(1); }
' > "$WORK/owner" 2>&1; then
  pass "the agent can rewrite none of its own code"
else
  fail "owned or writable by the agent: $(cat "$WORK/owner")"
fi
if docker run --rm --network none --entrypoint sh "$IMAGE" -c true > /dev/null 2>&1; then
  fail "the image has a shell"
else
  pass "no shell in the image"
fi

# 7. The size budget.
bytes="$(docker image inspect --format '{{.Size}}' "$IMAGE")"
if [ "$bytes" -le "$MAX_BYTES" ]; then
  pass "size $((bytes / 1024 / 1024)) MiB, under the 250 MiB budget"
else
  fail "size $((bytes / 1024 / 1024)) MiB exceeds the 250 MiB budget"
fi

# 8. The labels a registry and a scanner read; the version is the CLI's, which
#    is also the tag a published image carries.
label() { docker image inspect --format "{{ index .Config.Labels \"$1\" }}" "$IMAGE"; }
for name in org.opencontainers.image.source org.opencontainers.image.licenses org.opencontainers.image.revision; do
  value="$(label "$name")"
  if [ -n "$value" ] && [ "$value" != "<no value>" ]; then pass "label $name = $value"; else fail "label $name is missing"; fi
done
cli_version="$(sed -n 's/^ *@mihari\/cloudmap-cli  *\([^ ]*\).*/\1/p' "$WORK/doctor" | head -n 1)"
if [ -n "$cli_version" ] && [ "$(label org.opencontainers.image.version)" = "$cli_version" ]; then
  pass "label org.opencontainers.image.version = $cli_version, the CLI it holds"
else
  fail "version label '$(label org.opencontainers.image.version)' is not the CLI's '$cli_version'"
fi

printf 'Summary: %s failed\n' "$failures"
[ "$failures" -eq 0 ]
