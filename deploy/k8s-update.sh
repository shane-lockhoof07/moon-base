#!/usr/bin/env bash
#
# Build, push and roll out Moon Base on a single-node k3s cluster.
#
# Runs ON the node: images are built locally and pushed to a local registry,
# then the manifests are rendered with kustomize and applied.
#
#   deploy/k8s-update.sh                         base manifests (moon-base.example.com)
#   deploy/k8s-update.sh --overlay ../my/overlay your hostname, drives and IPs
#   deploy/k8s-update.sh --skip-build            apply manifests only
#   deploy/k8s-update.sh frontend                only the frontend (also: api)
#
# First time? Create the Secret (deploy/k8s/secrets.example.yaml) and install
# the host collector (host/install.sh).
#
set -euo pipefail

GREEN='\033[0;32m'; BLUE='\033[0;34m'; RED='\033[0;31m'; NC='\033[0m'
info() { echo -e "${BLUE}$*${NC}"; }
ok()   { echo -e "${GREEN}$*${NC}"; }
err()  { echo -e "${RED}$*${NC}" >&2; }

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NS="moon-base"
OVERLAY="$REPO/deploy/k8s/base"
REGISTRY="localhost:32000"
TAG="latest"
REBUILD=false
SKIP_BUILD=false
COMPONENTS=()

# k3s keeps its kubeconfig root-readable only.
KUBECTL="kubectl"
[[ -r /etc/rancher/k3s/k3s.yaml ]] || KUBECTL="sudo kubectl"

usage() { sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
    case "$1" in
        --overlay) OVERLAY="$(cd "$2" && pwd)"; shift 2 ;;
        --registry) REGISTRY="$2"; shift 2 ;;
        --rebuild) REBUILD=true; shift ;;
        --skip-build) SKIP_BUILD=true; shift ;;
        -h|--help) usage; exit 0 ;;
        api|frontend) COMPONENTS+=("$1"); shift ;;
        *) err "Unknown argument: $1"; usage; exit 1 ;;
    esac
done
[[ ${#COMPONENTS[@]} -gt 0 ]] || COMPONENTS=(api frontend)

if ! $KUBECTL get secret moon-base-secrets -n "$NS" >/dev/null 2>&1; then
    err "Secret moon-base-secrets is missing in namespace $NS."
    err "Create it first: deploy/k8s/secrets.example.yaml"
    exit 1
fi

build_and_push() {
    local context="$1" image="$REGISTRY/$2:$TAG" args=()
    $REBUILD && args+=(--no-cache)
    info "Building $image"
    # Stamp the commit, so a running pod can be traced back to it.
    docker build "${args[@]}" \
        --label "org.opencontainers.image.revision=$(git -C "$REPO" rev-parse --short HEAD 2>/dev/null || echo unknown)" \
        -t "$image" "$context"
    docker push "$image"
}

if ! $SKIP_BUILD; then
    for c in "${COMPONENTS[@]}"; do
        case "$c" in
            api)      build_and_push "$REPO/api" moon-base-api ;;
            frontend) build_and_push "$REPO/web" moon-base-web ;;
        esac
    done
fi

# An overlay usually lives outside this repo (it holds your hostnames), so
# kustomize must be allowed to load the base from here.
info "Applying $OVERLAY"
$KUBECTL kustomize --load-restrictor=LoadRestrictionsNone "$OVERLAY" | $KUBECTL apply -f -

# The tag is always :latest, so the manifests do not change between builds:
# a restart is what makes the pods pull the new image.
for c in "${COMPONENTS[@]}"; do
    info "Restarting $c"
    $KUBECTL rollout restart "deployment/$c" -n "$NS"
    $KUBECTL rollout status "deployment/$c" -n "$NS" --timeout=180s
done

ok "Deployed."
