# Commits and releases

Vibecalling is installed from this repository as a Claude Code marketplace (`claude plugin marketplace add vibecalling/vibecalling`, then `claude plugin install vibecalling@vibecalling`). The plugin, its marketplace and its MCP server are all called `vibecalling`, so its commands are `/vibecalling:call` and `/vibecalling:hangup` and its tools `mcp__plugin_vibecalling_vibecalling__*`. Installed copies live in Claude Code's plugin cache, not in a checkout: a change here reaches a session only once it is released and the plugin is updated.

## Commits

- One branch per change, from `main`. Conventional Commits, always with a body: `fix(link): …`, `feat(hooks): …`, `docs: …`.
- Docs changes and behaviour changes go in separate commits.
- `bun run check` must pass before every commit; CI runs it on every push and PR. If dependencies changed, stage `bun.lock`.

## Releasing

- Any change to `src/`, `hooks/`, `commands/`, `.mcp.json` or `.claude-plugin/` bumps `version` in `.claude-plugin/plugin.json`, and the same `version` in `package.json` (semver; while 0.x: patch for fixes and wording, minor for new features or breaking changes).
- It reaches `main` only through a GitHub PR. **Why:** Claude Code updates an installed plugin only when a version bump reaches the marketplace's default branch; a bump that never lands there is never seen.
- Once merged, tag the merge commit `vX.Y.Z` (the new version) and push the tag. **Why:** Vibecalling's gateway depends on this repository pinned to a tag, for `src/protocol.ts` and for its tests against the real client.
- **The gateway goes first.** A release that raises `PROTOCOL_VERSION` (see protocol.md) needs a gateway that accepts the new version deployed before it reaches `main`. For such a release, tag the PR's head commit before merging (merge with a merge commit, so the tagged commit stays in `main`'s history): the gateway pins that tag and is deployed, then the PR is merged.
- Updating an install: `claude plugin marketplace update vibecalling`, then `claude plugin update vibecalling@vibecalling`. Running sessions keep the old version until they restart.
