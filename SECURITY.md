# Security

Please report security issues privately to **support@vibecalling.app**, not in a public issue. Say what you found, how to reproduce it and which plugin version you used (`version` in `.claude-plugin/plugin.json`). We answer as soon as we can and credit you in the fix if you want.

This repository is the plugin only: the client that runs on your machine. Issues in Vibecalling's servers (the gateway at `gw.vibecalling.app`, the web app at `app.vibecalling.app`) go to the same address.

## What the plugin keeps and sends

- It keeps one secret, your Vibecalling token, in `~/.config/vibecalling/.env`. It sends it only to Vibecalling's gateway, in an `Authorization` header, never in a URL.
- During a call it sends what the call needs: the text Claude says or writes, a permission prompt's preview, and short status labels (a file's name, a command cut to 80 characters). Never a tool's whole input. See [docs/agents/protocol.md](docs/agents/protocol.md).
- It has no runtime dependencies, and it never talks to Discord or ElevenLabs itself.
