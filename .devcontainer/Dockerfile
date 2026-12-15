# Toolchain only, with no COPY: the source is bind-mounted, so code changes never rebuild this.
# Every worktree shares the layer cache, and only an edit to this file builds new layers.
# Keep the Bun version in step with `packageManager` in package.json.
FROM oven/bun:1.4.4

# gc.worktreePruneExpire: other worktrees' paths are not mounted, so git must not prune them.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git openssh-client sudo \
 && rm -rf /var/lib/apt/lists/* \
 && echo 'bun ALL=(root) NOPASSWD:ALL' > /etc/sudoers.d/bun \
 && git config --system gc.worktreePruneExpire never

USER bun
