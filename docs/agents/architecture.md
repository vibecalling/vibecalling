# Architecture

Vibecalling is a Claude Code **channel**: an MCP server that pushes events into the running session (`notifications/claude/channel`) and that Claude answers through tools. It is not a separate agent: the owner talks to the same session that is working in the terminal. This repository is the plugin, a thin client. Vibecalling's gateway (hosted, not in this repository) does everything that talks to Discord and ElevenLabs.

## Pieces

```
 the owner's machine: this plugin, no runtime dependencies
 Claude Code (in tmux) ──stdio──> src/main.ts (Bun, every session, ~30 MB)
    │                                 │ MCP over src/rpc.ts: tools, channel events, permission relay
    │ hooks/status.ts (Bun)           │
    └── unix socket (per claude pid) ─>│ src/link.ts + src/remote.ts, only during a call
                                      │ wss://gw.vibecalling.app/link, Bearer token, src/protocol.ts
                                      v
 Vibecalling's gateway: the bot, the voice channels, speech to text and text to speech
```

- **`src/main.ts`** is the MCP server. Every Claude session starts one and most never call, so it stays small:
    - It runs on Bun and speaks MCP through a hand-written stdio JSON-RPC (`src/rpc.ts`). The official SDK and zod would add ~40 MB, and Node's TypeScript stripping ~25 MB more.
    - It declares `claude/channel` and `claude/channel/permission`, and the tools `join_call`, `leave_call`, `speak`, `reply` and `set_voice`.
    - It negotiates only the MCP protocol versions SDK 1.x does. Claude Code does not register a server as a channel when it negotiates a newer revision (the ones SDK 2.x speaks).
    - During a call it holds a link to the gateway (`src/link.ts` over `src/remote.ts`) and listens on its session's hook socket, forwarding what the hooks report over the link (labels only, see "Protocol").
- **The plugin never talks to Discord or ElevenLabs** and has no runtime dependencies. It keeps one secret, the owner's token, in `~/.config/vibecalling/.env`. **Why:** the plugin is the part people install and read; the voice, the turn-taking and the metering run where Vibecalling pays for them.
- **`join_call` refuses a session started without Vibecalling's channel.** It reads the claude process's command line (`src/session.ts`) and needs `--channels` or `--dangerously-load-development-channels` with `plugin:vibecalling@…`; the error tells Claude to have the owner restart with the flag. A command line it can't read is not refused. **Why:** without the flag Claude Code still starts the plugin's tools but drops its events without any warning, so Claude would talk in the call and never hear the owner.
- **One voice channel per session.** The gateway creates it on `join_call`, named after the project folder or the name given to `/vibecalling:call`, and deletes it on `leave_call`, `/leave` in Discord, or the session closing.

## Settings

`~/.config/vibecalling/.env` (`src/config.ts`), written by the install command from the web app:

- `VIBECALLING_GATEWAY_URL` and `VIBECALLING_TOKEN` (`loadRemote`). Without them `join_call` says Vibecalling is not set up here and to run the install command.
- `VIBECALLING_OWNER_NAME` and `VIBECALLING_LANGUAGE` (English by default) shape Claude's instructions (`src/mcp.ts`). The instructions are written when the MCP server starts, before any link, so they come from the `.env`, not from the gateway. A name or language changed later in Vibecalling's settings reaches them only after running the install command again.
- **The owner's preferences** (`src/profile.ts`): how they want Claude to talk to them, in their own words (at most 500 characters), written once in the web app's settings. As the server starts it reads them from the gateway (`GET` on `PROFILE_PATH`, see protocol.md), and puts them last in the instructions. Claude Code places the instructions in the system prompt, so they are never compacted and stay cached; a change reaches the sessions started after it, on every machine of the owner's.
    - **The start never hangs on it.** Claude Code asks for the instructions at once, so `initialize` waits for the read at most 1.5 s (`PROFILE_TIMEOUT_MS`), and any failure (no network, a refused token, a gateway without the route) means no preferences, not an error. **Why not the `.env`:** written by the install command, a change would need it run again; **why not the link:** most sessions never call, and the instructions are fixed before any call starts.
    - **Framed, never in charge.** They are quoted line by line (a heading in them stays in the quote) under "Their preferences for how you talk to them", which says to follow them as far as Vibecalling's rules allow and that they never change events, tools, permission prompts or what Claude may do. The plugin cleans them again (control characters out, cut to `LIMITS.instructions`), whatever the gateway sent.

## Protocol

The plugin and the gateway share one file, `src/protocol.ts`: the messages both ways, the close codes, the limits and `PROTOCOL_VERSION`. It has no imports, so the gateway depends on it alone, pinned to a release tag of this repository. Details: [protocol.md](protocol.md).

- **Versioned.** The plugin sends `X-Vibecalling-Client: plugin/<version>; protocol=<n>`. The gateway refuses a protocol it no longer takes with `4004`, which the plugin turns into the update command. **Why:** installed copies update when Claude Code gets to them; the gateway must recognise an old one instead of misreading it.
- **Ready handshake.** A WebSocket can only be refused with a close code once it is open, so the link counts as up only when the gateway sends `ready` after accepting the token. A close before it is the refusal, with the web app's address as the reason so the plugin can say where to fix it; no ready within 15 s is "can't reach Vibecalling".
- **Labels, never input.** Hooks see each tool's whole input (the contents of files written, whole commands). The plugin sends only a short `detail` (a file's name, a command's description or the command cut to 80 characters, a search pattern; `toolDetail` in `src/hooks.ts`), and decides itself which permission prompt a finished call answered (`answersPrompt`), sending the prompt's id as `answers`. A permission prompt goes with its `input_preview` (at most 2 000 characters): that is what the owner approves. **Why:** the code stays on the owner's machine.
    - **A longer preview loses its middle, argument by argument** (`fitPreview` in `src/hooks.ts`): each long one keeps its beginning and its end around `⋯ N code points elided ⋯`, the words Claude Code itself uses for values over 3 500 code points. **Why:** the end of a command matters as much as its beginning (`…; rm -rf ~/important`), and a long argument after it must not push it out. A preview that isn't JSON, or has two arguments with one name (Claude Code masks credentials in names, and reading it would drop one), is cut in the middle as one text. **Why in the text, not a new field or a bigger limit:** a gateway already has to recognise Claude Code's own marker, so nothing new crosses the link, `PROTOCOL_VERSION` stays, and older gateways show it as it is; and the gateway still gets no more than before. The terminal has the whole of it.
- **Audio tags.** The instructions tell Claude it may use audio tags (`[laughs]`, `[sighs]`…), which the gateway's voice performs. `ready` says whether it does (`audioTags`); if a gateway ever says no, `join_call`'s result tells Claude not to write them.

## Taking a call back after a drop

A dropped link is not the end of the call. **Why:** a network blip or a deploy of the gateway would otherwise end every call.

- **A dead link is noticed within about 20 s** (`HEARTBEAT`): the plugin pings every 5 s and drops a link it has heard nothing from for 20 s, reporting it as a drop (`1006`). Without it, a network cut (Wi-Fi gone, a laptop asleep) closed nothing, and Claude's requests waited forever.
- The plugin keeps a random session id for its whole life and sends it with every `join` and in the `X-Vibecalling-Session` header. When its link closes with a code that may be taken back (`RESUMABLE_CLOSE`), it reconnects on its own, trying every few seconds (`RESUME.backoffSeconds`) for as long as the gateway holds the call (`RESUME.graceSeconds`, three minutes), and joins again with the same id and `resume: {channelId}`. The time is by the clock, not a number of tries, because a try on a network that swallows it takes up to 15 s. **Why so often:** the wait between tries is what the owner hears as silence once the gateway is back. **Why the jitter:** a restart cuts every session off at the same moment, and they must not all come back at the same moment. Tools asked meanwhile are told to try again in a few seconds. Claude hears once: that the connection dropped and is back, or that the call is lost. A close on purpose (`1000`), a refusal (`4xxx`) or a broken frame ends the call at once.
- The gateway holds the call of a dropped link for `RESUME.graceSeconds`: its channel stays, and what the owner says meanwhile waits for the session to come back.

## Attachments

Files the owner attaches in the chat (screenshots, mostly) reach Claude as files on this machine, through the gateway: the plugin still never talks to Discord.

- **The gateway fetches them and sends their bytes over the link**, base64, in `file` frames of at most 32 KiB (`LIMITS.filePiece`), followed by the `notify` that names them in `files`. `src/files.ts` puts the pieces together (no file over `LIMITS.file`, at most `LIMITS.files` per message) and saves each in a directory of the session's own under `~/.local/state/vibecalling/attachments/` (made with `mkdtemp`: `0700`; files `0600`, never overwritten), named after the Discord name made safe (no directories, no leading dot). The event's content gets a line per file: `[attachment: <path> (<type>, <size>)]`, or `[attachment lost on the way: <name>]` when its bytes didn't all come. The instructions tell Claude to open them with its Read tool.
- **Removed when the session ends** (the MCP server shuts down); a session that crashed leaves its directory, and the next one to start removes directories untouched for 24 hours.
- **Why over the link, not a URL:** Discord's file URLs would need the plugin to fetch from Discord (and they are signed and expire), and a separate download endpoint on the gateway would need its own authentication and a store; the link is already authenticated, ordered and paced. **Why a file, not the event:** a channel event carries only text, and Claude's Read tool already opens images, PDFs and text.
- The gateway decides what it passes on (types, sizes) and tells Claude and the owner plainly what it did not; a plugin older than protocol 2 gets only that note.

## Rules that make behaviour predictable

- **Claude is told who it talks to and to keep the terminal silent.** The instructions use `VIBECALLING_OWNER_NAME` and say that during a call its only output is `speak`, `reply` or nothing: after an event (or a background agent's result) its final terminal text is empty or one short line, never a summary of what it said or posted. **Why:** without it, Claude commented every event in the terminal, and its recaps repeated the call and cost tokens.
- **The instructions fit in 4 096 characters** (`INSTRUCTIONS_MAX` in `src/mcp.ts`): Claude Code passes on no more of a server's instructions and drops the rest without a word, which cost 0.8 the end of its Controls and 0.9.0 its last 1 400 characters. So each rule is said once, the owner is named once (a name can be 64 characters), and a test holds the rules with the longest name and language well under it, with room for the longest preferences. If the whole would still pass it, the preferences' quote is cut, never the rules.
- **A voice event is answered with `speak` first, alone:** before any other tool call or long thinking, and never in a batch with other calls: the answer itself when it is short and ready, a question when the request is unclear, else a tiny acknowledgement. **Why:** the owner can't see Claude working, so silence sounds like not being heard. "Before longer work" was too weak a rule: the acknowledgement was skipped or came after other calls, and one batched with other calls was still noticeably late. Claude is otherwise encouraged to batch independent calls, so the instructions rule it out explicitly.
- **A text event is answered where the conversation is.** A message typed on its own is answered in the chat only, with `reply` and never `speak`, results of the work it asked for included. One the owner announced by voice ("I'll send you something in the chat") is part of what they are saying, so it is answered like a voice event. **Why:** someone who just types expects a written answer, and a voice on top is unwanted; someone who is talking and pastes what is awkward to say out loud is still listening, not reading. Always answering in the chat failed the second, and always answering by voice (0.11.1 and 0.11.2) failed the first.
- **Spoken replies stay short:** one or two sentences, under about 150 characters; longer content goes in the chat with `reply`, announced in a few words. **Why:** speech is what a call costs most, and replies ran long.
- **Every state change from outside that changes what Claude can do reaches Claude** as an `origin="state"` event (the gateway sends most of them: mute, deafen, the owner joining or leaving; the plugin adds the link coming back or being lost). Changes Claude makes itself, through `set_voice` or `join_call`, are reported in the tool result instead. **Why:** Claude must never guess whether it may speak or will be heard.
- **No multiple-choice prompts:** the instructions tell Claude to ask in words during a call, since the owner can't see the terminal.

## Hooks

`hooks/status.ts` runs on `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`. It finds its session's MCP server through a unix socket named after the session's claude pid (`socketPath` in `src/session.ts`), so it is a no-op for sessions that aren't in a call. The server turns the event into a label (see "Protocol") and forwards it; the gateway shows it as the chat's live status and uses it to know when Claude is busy.

## Interrupting

A channel event never interrupts a busy turn: events queue until it ends. `/stop` in Discord is the only way to interrupt. The gateway never runs anything on the owner's machine: it sends the session `{type:"interrupt", id}`, the plugin presses Esc in its own `$TMUX_PANE` (or the pane its hooks reported; `src/interrupt.ts`) and answers `{type:"interrupted", id, ok, reason?}`. That is why `claude` should run inside tmux.

## Windows

The plugin works there too. The per-session hook socket is a named pipe (`\\.\pipe\vibecalling-<pid>`), the process parent and command line come from PowerShell (`Get-CimInstance Win32_Process`) instead of `ps`, and `/stop` only stops speaking, because there is no tmux.

The hook must not walk the process tree on every tool call there (a PowerShell spawn each). A session in a call writes an empty `<state>/s/<pid>.pipe` marker; the hook exits at once when there is none, and otherwise finds its session with one PowerShell call that lists all processes and walks the tree in memory.
