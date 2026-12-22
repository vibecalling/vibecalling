// The contract between the plugin and the hub that serves its calls: the messages both ways, the
// close codes and the protocol version. Only types and constants, and no imports, so the server
// can depend on this file alone.

/**
 * The version of this contract. A change that an older peer can't read raises it. 2: the gateway
 * may pass on the owner's chat attachments (`file` pieces, `notify.files`).
 */
export const PROTOCOL_VERSION = 2;

/** A permission prompt as Claude Code relays it to a channel. */
export type PermissionRequest = {
    request_id: string;
    tool_name: string;
    description: string;
    input_preview: string;
};

/**
 * What a session is doing, from Claude Code's hooks. Only labels: never the tool's input. `detail`
 * is a short, human label the plugin picks (a file's name, a command or its description cut short,
 * a search pattern), and `answers` names the permission prompt this finished call answered in the
 * terminal, so the prompt's buttons can go.
 */
export type HookEvent = {
    event: "UserPromptSubmit" | "PreToolUse" | "PostToolUse" | "Stop";
    tool_name?: string;
    detail?: string;
    answers?: string;
};

/** How the session's /stop went. */
export type InterruptResult =
    | { ok: true }
    /** windows: no tmux there; no-tmux: the session isn't in tmux; failed: tmux refused; no-answer: the session didn't reply. */
    | { ok: false; reason: "windows" | "no-tmux" | "failed" | "no-answer" };

/**
 * A file the owner attached to a chat message, passed on with the event that mentions it. Its bytes
 * come first, in `file` frames with the same `id`; `size` is their total, in bytes.
 */
export type Attachment = { id: string; name: string; contentType: string; size: number };

export type Request =
    /**
     * `name`: what to call the session's voice channel (the project folder, or the owner's pick).
     * `sessionId`: a random id the plugin keeps for its whole life, so a link that dropped can take
     * its call back. `resume`: sent only when the plugin reconnects on its own after a drop, with
     * the channel its call was in.
     */
    | {
          method: "join";
          name: string;
          sessionId: string;
          resume?: { channelId: string };
      }
    | { method: "leave" }
    | { method: "speak"; text: string }
    | { method: "reply"; text: string; replyTo?: string }
    | { method: "setVoice"; voice: { muted?: boolean; deafened?: boolean } };

export type ToHub =
    | ({ type: "request"; id: number } & Request)
    /** `detail`: the same short label as a hook's, for the prompt's heading. */
    | { type: "permission_request"; request: PermissionRequest; detail?: string }
    | { type: "hook"; event: HookEvent }
    /** The session's answer to an "interrupt". */
    | ({ type: "interrupted"; id: number } & InterruptResult);

export type FromHub =
    /** `channelId`: a join's answer only, the voice channel the call is in (for `resume`). */
    | {
          type: "response";
          id: number;
          result?: string;
          error?: string;
          expected?: boolean;
          channelId?: string;
      }
    /**
     * An event for Claude. `files` (protocol 2): the attachments of the owner's chat message, whose
     * pieces came just before; the plugin saves them and tells Claude where they are.
     */
    | { type: "notify"; content: string; meta: Record<string, string>; files?: Attachment[] }
    /**
     * A piece of an attachment's bytes, base64, at most `LIMITS.filePiece` bytes before encoding.
     * The pieces of one file come in order, all before the notify that names it (protocol 2).
     */
    | { type: "file"; id: string; data: string }
    | { type: "permission"; request_id: string; behavior: "allow" | "deny" }
    /** The call ended from Discord (the owner's /leave, the channel deleted). */
    | { type: "ended" }
    /**
     * Sent once the token is accepted; the link is up from then. `protocol` is the version the
     * gateway speaks, `audioTags` whether its voice performs tags like [laughs].
     */
    | { type: "ready"; protocol: number; audioTags: boolean; ownerName?: string; language?: string }
    /** The owner used /stop: press Esc in the session's own tmux pane and answer. */
    | { type: "interrupt"; id: number };

/** One end of the link, whatever carries it. */
export interface LinkPeer<Out, In> {
    send(m: Out): void;
    close(): void;
    onMessage(h: (m: In) => void): void;
    /** `code`: the WebSocket close code (1000 when the plugin closed it on purpose). */
    onClose(h: (code: number) => void): void;
}

/**
 * Taking a call back after its link dropped (not closed on purpose), with the same `sessionId`.
 * Nothing here crosses the link: each side works with a peer that has other numbers.
 */
export const RESUME = {
    /**
     * How long the gateway keeps the call, at least, and how long the plugin goes on trying, from
     * the drop. (60 until plugin 0.10.1.)
     */
    graceSeconds: 180,
    /** The plugin's waits between tries; the last one repeats until `graceSeconds` have passed. */
    backoffSeconds: [1, 2, 3, 4],
    /**
     * Each wait is drawn at random up to this share shorter or longer, so the sessions a restart
     * cut off at the same moment don't all come back at the same moment.
     */
    jitter: 0.5,
} as const;

/**
 * Close codes after which a call may be taken back: the link dropped, or the gateway went away
 * (restart, deploy). Any other code is final: 1000 is the plugin leaving on purpose, 4xxx a
 * refusal, 1008/1009 a broken frame.
 */
export const RESUMABLE_CLOSE: readonly number[] = [1001, 1005, 1006, 1011, 1012, 1013, 1014];

/** WebSocket close codes the gateway refuses or ends a link with; the reason is the app's address. */
export const CLOSE = {
    /** The token is not valid: the fix is in the app's /settings. */
    TOKEN: 4001,
    /** The plan is not active: /billing. */
    PLAN: 4002,
    /** Vibecalling is not in a Discord server of the owner's: /onboarding. */
    SERVER: 4003,
    /** The API can't say who the token belongs to. */
    API_DOWN: 1011,
    /** The gateway is restarting and takes no new links. */
    RESTARTING: 1012,
    /** The plugin speaks a protocol older than the gateway takes: it needs an update. */
    CLIENT_TOO_OLD: 4004,
    /** Too many sessions for this account, or too many frames on this link. */
    TOO_MANY: 4005,
    /** The gateway is shutting down (sent after "ended"). */
    GOING_AWAY: 1001,
    /** Too many frames the gateway could not read. */
    POLICY: 1008,
} as const;

/**
 * The header the plugin sends when it links: `plugin/<version>; protocol=<PROTOCOL_VERSION>`. The
 * gateway refuses a protocol it no longer speaks with CLOSE.CLIENT_TOO_OLD.
 */
export const CLIENT_HEADER = "X-Vibecalling-Client";

/**
 * The header with the plugin's `sessionId` (the same as its joins'), sent on every link. A link
 * that comes with the id of a link the gateway still holds replaces it: the old one is dead (the
 * plugin linked again), so it neither counts toward the account's sessions nor stays open.
 */
export const SESSION_HEADER = "X-Vibecalling-Session";

/**
 * How a link that died without a close (a network cut, a machine asleep) is noticed, on both
 * sides. The plugin pings every `pingSeconds`, and the gateway answers; each side closes a link it
 * has heard nothing from (a frame, a ping or a pong) for `deadSeconds`, as a drop (1006). The
 * gateway also pings a link that is quiet, so an older plugin that doesn't ping stays up. Well
 * under RESUME.graceSeconds, so the grace starts soon after the cut and the plugin's tries fall
 * within it.
 */
export const HEARTBEAT = { pingSeconds: 5, deadSeconds: 20 } as const;

/** The most the gateway takes, in characters (bytes for a frame). Longer is refused. */
export const LIMITS = {
    /** One WebSocket frame, in bytes. */
    frame: 64 * 1024,
    /** A session's channel name; longer is cut. */
    name: 96,
    speak: 4_000,
    reply: 8_000,
    /**
     * A permission prompt's input preview, and its description. The plugin takes the middle out of
     * longer ones and says so in its place, as Claude Code does: "⋯ 1534 code points elided ⋯".
     * (Until plugin 0.11.1 it kept only the beginning, and said nothing.)
     */
    preview: 2_000,
    /** A hook's or a prompt's detail label. */
    detail: 120,
    /** One attachment the gateway passes on, in bytes; bigger ones are refused, not sent. */
    file: 10 * 1024 * 1024,
    /** Attachments passed on from one chat message. */
    files: 4,
    /** One `file` piece, in bytes before base64: its frame stays well under `frame`. */
    filePiece: 32 * 1024,
    /** The owner's instructions for how Claude talks to them (`Profile.instructions`). */
    instructions: 500,
} as const;

/**
 * Where the plugin reads the owner's profile when it starts, before any call: an HTTP GET on the
 * gateway's own host (VIBECALLING_GATEWAY_URL with http(s) for ws(s), and this path), with
 * `Authorization: Bearer <token>` and CLIENT_HEADER. A 200 answers a `Profile` as JSON; anything
 * else (a refused token, a gateway without the route, no answer in time) means none, and the
 * plugin starts without it. It is not part of the link, so PROTOCOL_VERSION doesn't cover it.
 */
export const PROFILE_PATH = "/profile";

/**
 * The owner's profile, as the plugin reads it at start. `instructions`: how the owner wants Claude
 * to talk to them, in their own words, at most LIMITS.instructions characters; absent when they
 * wrote none. Fields may be added: the plugin ignores what it doesn't know.
 */
export type Profile = { instructions?: string };
