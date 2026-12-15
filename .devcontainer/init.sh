#!/bin/sh
# Runs on the host before the container starts, from the workspace folder.
# The image tag is the Dockerfile's hash: worktrees with the same Dockerfile share one image and
# skip the build, and editing it in one worktree builds a new tag without touching the others.
set -eu
image="project-os-dev:$(git hash-object .devcontainer/Dockerfile | cut -c1-12)"
docker image inspect "$image" >/dev/null 2>&1 || docker build -t "$image" .devcontainer

# Read by compose.yml.
cat >.devcontainer/.env <<ENV
DEV_IMAGE=$image
WORKSPACE=$(pwd -P)
GIT_COMMON_DIR=$(git rev-parse --path-format=absolute --git-common-dir)
ENV
