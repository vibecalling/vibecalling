# AGENTS.md

Vibecalling's Claude Code plugin. Vibecalling puts a running Claude Code session in a Discord voice call with its owner, so they can talk to it while gaming. The plugin is a channel (an MCP server that pushes events into the session) and a thin client: during a call it links the session to Vibecalling's gateway over a WebSocket, speaking the protocol in `src/protocol.ts`. Everything that talks to Discord and ElevenLabs runs on the gateway, which is not in this repository.

This file is an orientation and an index. Explanations live in `docs/agents/`. Read the linked doc before working in its area. Keep this file short.

## Commands

```sh
bun install
bun run check    # lint + typecheck + tests; must pass before every commit
bun run start    # the MCP server (Claude Code starts it; by hand only for debugging)
```

## Hard rules

1. Bun is the only package manager and the plugin's runtime. Never npm, pnpm or yarn.
2. Source is TypeScript with erasable syntax only, and relative imports end in `.ts`.
3. The plugin has no runtime dependencies and never talks to Discord or ElevenLabs. Its one secret is the owner's token, in `~/.config/vibecalling/.env`. See architecture for why.
4. The protocol is a public contract: every change to `src/protocol.ts` stays readable by the other side or raises `PROTOCOL_VERSION`, and is described in protocol.md.
5. Minimal data to the server: the plugin sends only what the call needs (text to say or write, a permission prompt's preview, short labels), never a tool's whole input.
6. Every change that Claude did not make itself and that changes what it can do (speak, be heard, who is in its channel) reaches Claude as a state event. Never add a silent mode switch.
7. Any change to what the plugin ships bumps `version` in `.claude-plugin/plugin.json` (and `package.json`), reaches `main` only through a GitHub PR, and is tagged `vX.Y.Z` once merged. See release.
8. No references to private infrastructure: only the public `vibecalling.app` domains.

## Docs

| Doc                                                        | Read when                                                                    |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| [docs/agents/architecture.md](docs/agents/architecture.md) | Changing anything in `src/` or `hooks/`, or wondering why it is built so     |
| [docs/agents/protocol.md](docs/agents/protocol.md)         | Changing what the plugin and the gateway send each other (`src/protocol.ts`) |
| [docs/agents/release.md](docs/agents/release.md)           | Committing, opening a PR, or releasing a version so installed copies get it  |

## Keeping docs current

`docs/agents/` describes how things work now and why each decision was made. When behaviour changes, update the doc that describes it. A new topic gets a new file and one line in the table above.
