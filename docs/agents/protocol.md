# Protocol

The contract between the plugin and the gateway. Its source of truth is `src/protocol.ts`: types and constants only, no imports. This page says what each message is for and the rules for changing it. Why it is built this way: [architecture.md](architecture.md), "Protocol" and "Taking a call back after a drop".

## Versions

- **1:** the first.
- **2:** the gateway may pass on the owner's chat attachments (`file`, `notify.files`). It sends them only to a plugin that says protocol 2; an older one gets a line in the event saying the file was not passed on.

## Rules for changing it

- **The protocol is a public contract.** `src/protocol.ts` changes here first, in a tagged release; the gateway depends on this repository pinned to a tag and follows.
- **Every change either stays readable by the other side or raises `PROTOCOL_VERSION`.** A new optional field that the other side may ignore is fine as it is. Anything else (a new required field, a changed meaning, a removed message) raises it.
- **The gateway takes every version from its `MIN_PROTOCOL` up.** Raise `MIN_PROTOCOL` only once the plugin that speaks the newer version has been public for some weeks: an installed third-party plugin updates when Claude Code gets to it.
- **The gateway reads every frame against a schema that must match `ToHub` exactly.** Its typechecker enforces it against the pinned tag, so a change here reaches the gateway only together with its schema.
- **Minimal data:** the plugin sends what the call needs (text to say or write, a permission prompt's preview, short labels), never a tool's whole input.

## Transport

- `GET wss://gw.vibecalling.app/link` (the address is `VIBECALLING_GATEWAY_URL`), with `Authorization: Bearer <token>`, `X-Vibecalling-Client: plugin/<semver>; protocol=<PROTOCOL_VERSION>` and `X-Vibecalling-Session: <sessionId>` (`SESSION_HEADER`, the same id as the joins'). The token is never in the URL.
- One JSON message per WebSocket frame, at most 64 KiB (`LIMITS.frame`); a bigger one closes the link with `1009`.
- **Heartbeat** (`HEARTBEAT`): WebSocket pings, not messages. The plugin pings every 5 s; each side drops a link it has heard nothing from (a frame, a ping or a pong) for 20 s, as a drop (`1006`). The gateway also pings a quiet link, so a plugin that doesn't ping stays up.
- **A session links again:** a link whose `X-Vibecalling-Session` matches a link the gateway still holds for that account replaces it: the old one is dropped (`1006`, so its call is held) and doesn't count toward the account's 5 sessions.

## Handshake

The gateway checks the protocol, then the token, then answers `{type:"ready", protocol, audioTags, ownerName?, language?}`. The link is up only after `ready`; no `ready` within 15 s is "can't reach Vibecalling".

## Close codes (`CLOSE`)

The reason is the web app's address.

| Code   | Meaning                                                   | The plugin               |
| ------ | --------------------------------------------------------- | ------------------------ |
| `4001` | token not valid                                           | points to `/settings`    |
| `4002` | plan not active                                           | points to `/billing`     |
| `4003` | Vibecalling not in a server of the owner's                | points to `/onboarding`  |
| `4004` | the plugin's protocol is older than `MIN_PROTOCOL`        | gives the update command |
| `4005` | too many sessions on the account, or too many frames      | final                    |
| `1008` | too many frames the gateway could not read                | final                    |
| `1009` | a frame over 64 KiB                                       | final                    |
| `1011` | the API is down                                           | retries                  |
| `1012` | the gateway is restarting                                 | retries                  |
| `1000` | closed on purpose (by the plugin: leaving, shutting down) | the call ends at once    |

After `ready`, a close with a code in `RESUMABLE_CLOSE` (`1001`, `1005`, `1006`, `1011`, `1012`, `1013`, `1014`) lets the plugin take its call back; any other ends it.

## Plugin → gateway (`ToHub`)

- `{type:"request", id, method:"join", name, sessionId, resume?}`: `name` is cut to 96 characters; `sessionId` is random and lives as long as the plugin's process; `resume: {channelId}` only on an automatic reconnect. The answer carries `channelId`.
- `{type:"request", id, method:"leave"}`
- `{type:"request", id, method:"speak", text}`: at most 4 000 characters.
- `{type:"request", id, method:"reply", text, replyTo?}`: at most 8 000 characters.
- `{type:"request", id, method:"setVoice", voice:{muted?, deafened?}}`
- `{type:"permission_request", request:{request_id, tool_name, description, input_preview}, detail?}`: the preview and the description at most 2 000 characters each (`LIMITS.preview`); `detail` the prompt's label. Longer ones lose their middle, never their end, with `⋯ N code points elided ⋯` in its place (see architecture.md, "Protocol"). Plugins up to 0.11.1 sent only the first 2 000 characters and said nothing, so for them the gateway takes a preview of exactly that length that isn't whole JSON as cut.
- `{type:"hook", event:{event, tool_name?, detail?, answers?}}`: `event` is `UserPromptSubmit`, `PreToolUse`, `PostToolUse` or `Stop`; `detail` a label of at most 120 characters (the plugin cuts its own to 80); `answers` the id of the permission prompt a finished call answered in the terminal.
- `{type:"interrupted", id, ok, reason?}`: the answer to `interrupt`.

Rates per link: 30 frames in a burst then 10 per second, 4 replies in a burst then 2 per second. A request over the rate is answered with an error.

## Gateway → plugin (`FromHub`)

- `{type:"response", id, result?, error?, expected?, channelId?}`: `expected` errors are for Claude to read (a `CallError`).
- `{type:"notify", content, meta, files?}`: an event for Claude; `meta.origin` is `voice`, `text` or `state`. `files` (protocol 2): the owner's chat attachments, `[{id, name, contentType, size}]`, at most `LIMITS.files` (4) of at most `LIMITS.file` (10 MiB) each; the plugin saves them and adds a line per file to `content` (architecture.md, "Attachments").
- `{type:"file", id, data}` (protocol 2): a piece of an attachment, base64 of at most `LIMITS.filePiece` (32 KiB) bytes. The pieces of a file come in order, all before the `notify` that names it; pieces no notify names are dropped.
- `{type:"permission", request_id, behavior}`: the owner answered a prompt in Discord.
- `{type:"ended"}`: the call ended (the owner's `/leave`, or a refusal after a refresh); the plugin closes the link and reports nothing more.
- `{type:"ready", …}`: see the handshake.
- `{type:"interrupt", id}`: the owner used `/stop`; the plugin presses Esc in its tmux pane and answers.

## The owner's profile (`PROFILE_PATH`)

Not part of the link: a plain HTTP request the plugin makes when its server starts, before any call.

- `GET https://gw.vibecalling.app/profile` (the gateway's address with `https` for `wss`, and `PROFILE_PATH`), with `Authorization: Bearer <token>` and `X-Vibecalling-Client`.
- A `200` answers a `Profile` as JSON: `{instructions?}`, the owner's preferences for how Claude talks to them, at most 500 characters (`LIMITS.instructions`). Fields may be added; the plugin ignores what it doesn't know.
- Anything else (a refused token, `404` from a gateway without the route, `429`, no answer within 1.5 s) means no profile: the plugin starts without it. So the route needs no `PROTOCOL_VERSION`: an older gateway or an older plugin just goes without.

## Taking a call back (`RESUME`)

The gateway holds a dropped call for at least `RESUME.graceSeconds` (180). For that long, by the clock, the plugin tries again: it waits `RESUME.backoffSeconds` (1, 2, 3, then 4 s each time), each wait up to `RESUME.jitter` (half) shorter or longer at random, and joins with the same `sessionId` and `resume`. An answer with an `expected` error means the call ended while the plugin was away.

These numbers are each side's own and never cross the link, so changing them doesn't raise `PROTOCOL_VERSION`. Until 0.10.1 they were 60 s and 1, 2, 4, 8, 15, 15, 15 s. An older plugin gives up sooner than the gateway does; a newer plugin whose call an older gateway already let go is told the call ended.
