# Vibecalling

Talk to your Claude Code session over a Discord voice call. Start a session, run `/vibecalling:call`, and it gets a voice channel of its own in your Discord server: speak there or type in its chat (drop a screenshot in, and Claude can open it), and Claude answers by voice or in the chat while it keeps working in the terminal. The chat also shows a live status, the permission prompts with Approve and Deny buttons, and a few slash commands (`/stop`, `/mute`, `/leave`…). Made for when you are away from the keyboard, like in the middle of a game.

This repository is the Claude Code plugin: a small client with no runtime dependencies. The voice, Discord and the speech run on Vibecalling's servers, so **you need a Vibecalling account** to use it. Sign up at [vibecalling.app](https://vibecalling.app).

## Install

The onboarding at [vibecalling.app](https://vibecalling.app) adds Vibecalling's bot to your server and gives you one install command with your token in it. It installs this plugin, saves your settings and, if you want, makes plain `claude` start with the channel on.

By hand, the plugin alone:

```sh
claude plugin marketplace add vibecalling/vibecalling
claude plugin install vibecalling@vibecalling
```

It also needs `~/.config/vibecalling/.env` (mode 600) with your token and the gateway's address, as the web app shows them:

```sh
VIBECALLING_GATEWAY_URL=wss://gw.vibecalling.app/link
VIBECALLING_TOKEN=<your token>
```

Then start Claude Code with the channel, in tmux if you want `/stop` in Discord to interrupt it:

```sh
claude --channels=plugin:vibecalling@vibecalling
```

In a session, `/vibecalling:call` joins (`/vibecalling:call name` names the channel) and `/vibecalling:hangup` ends the call.

## What it sends

The plugin sends Vibecalling's gateway only what the call needs: the text Claude says or writes, a permission prompt's preview, and short status labels. Never a file's contents or a whole command. When a session starts, it asks the gateway for the preferences you wrote in the Vibecalling app for how Claude talks to you, and adds them to Claude's instructions. The protocol is documented in [docs/agents/protocol.md](docs/agents/protocol.md). Security reports: [SECURITY.md](SECURITY.md).

## Develop

```sh
bun install
bun run check    # lint, typecheck and tests
```

How it is built and how to change it: [AGENTS.md](AGENTS.md) and [docs/agents/](docs/agents/).

## License

[MIT](LICENSE)
