// Vibecalling: a Claude Code channel that puts the running session in a Discord voice call.
// This MCP server runs on Bun and stays small (~30 MB), because every Claude session starts one and
// most never call. Discord and voice live on Vibecalling's gateway: join_call links to it over a
// WebSocket, authenticated with the owner's token.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server as NetServer } from "node:net";
import { basename, dirname, join } from "node:path";
import { ConfigError, loadProfile, loadRemote } from "./config.ts";
import { CallError } from "./errors.ts";
import { createInbox, sweepStale } from "./files.ts";
import { hookForGateway, type LocalHookEvent, promptForGateway } from "./hooks.ts";
import { answerInterrupt } from "./interrupt.ts";
import { createSessionLink } from "./link.ts";
import { instructions, TOOLS } from "./mcp.ts";
import { fetchProfile } from "./profile.ts";
import { LIMITS, type PermissionRequest, type Profile } from "./protocol.ts";
import { connectRemote, type RemoteLink } from "./remote.ts";
import { startRpcServer, type ToolResult } from "./rpc.ts";
import {
    commandLine,
    findClaudePid,
    loadsVibecallingChannel,
    pipeMarkerPath,
    STATE_DIR,
    socketPath,
} from "./session.ts";
import { VERSION } from "./version.ts";

const log = (msg: string) => process.stderr.write(`vibecalling: ${msg}\n`);
process.on("unhandledRejection", (e) => log(`unhandled rejection: ${e}`));

// --- the link to the gateway ---------------------------------------------------------------------

const claudePid = findClaudePid();
/** Permission prompts sent to the call and not answered yet, so the terminal's answer can clear them. */
const prompts = new Map<string, PermissionRequest>();
/** The session's tmux pane as the hooks report it, when this server's environment lacks it. */
let hookPane: string | null = null;
/** Every session's attachments, each in a private directory of its own; removed when it ends. */
const ATTACHMENTS_DIR = join(STATE_DIR, "attachments");
sweepStale(ATTACHMENTS_DIR);
const inbox = createInbox({ parent: ATTACHMENTS_DIR, log });

/** Links to the hosted gateway. */
function connectHub(sessionId: string): Promise<RemoteLink> {
    const remote = loadRemote();
    if (!remote)
        throw new CallError(
            "Vibecalling is not set up on this machine: the owner needs to run the install command from the Vibecalling app, then restart Claude Code.",
        );
    return connectRemote(remote, log, { sessionId });
}

const link = createSessionLink({
    connect: connectHub,
    onMessage: (m, l) => {
        switch (m.type) {
            case "file":
                return inbox.piece(m);
            case "notify":
                return server.notify("notifications/claude/channel", {
                    content: m.files ? inbox.deliver(m.content, m.files) : m.content,
                    meta: m.meta,
                });
            case "permission":
                prompts.delete(m.request_id);
                return server.notify("notifications/claude/channel/permission", {
                    request_id: m.request_id,
                    behavior: m.behavior,
                });
            case "interrupt": {
                // The gateway can't reach this machine's tmux: the owner's /stop is done here.
                const pane = process.env.TMUX_PANE ?? hookPane;
                void answerInterrupt(m.id, (a) => l.send(a), pane, log);
                return;
            }
        }
    },
    tell: (content) =>
        server.notify("notifications/claude/channel", { content, meta: { origin: "state" } }),
    onCall: (inCall) => {
        if (inCall) return startHookServer();
        stopHookServer();
        prompts.clear();
    },
    log,
});

/**
 * Refuses a call the owner could not be heard in: Claude Code started without Vibecalling's channel flag
 * starts Vibecalling's tools but drops its events without a word. Not checkable, and not refused: a
 * session whose command line can't be read, or with the flag but Vibecalling not on the allowlist (Claude
 * Code shows its own warning then).
 */
function checkChannelLoaded(): void {
    const args = claudePid === null ? null : commandLine(claudePid);
    if (args === null || loadsVibecallingChannel(args)) return;
    // TODO(polish): once installing Vibecalling sets up the managed-settings allowlist, point to the
    // install guide here instead of naming the development flag.
    throw new CallError(
        "This session was started without Vibecalling's channel, so nothing the owner says would reach you. Tell them, in the terminal, to restart Claude Code with `--channels=plugin:vibecalling@vibecalling` (or, if it is not on their channel allowlist, `--dangerously-load-development-channels=plugin:vibecalling@vibecalling`), then run /vibecalling:call again.",
    );
}

async function joinCall(name: string | undefined): Promise<string> {
    checkChannelLoaded();
    const folder = basename(process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
    const result = await link.join((name?.trim() || folder).slice(0, LIMITS.name));
    // The instructions assume a voice that performs audio tags; this gateway's doesn't.
    return link.ready()?.audioTags !== false
        ? result
        : `${result} This voice reads audio tags out: never write tags like [laughs] in speak.`;
}

// --- hooks: this session's progress, forwarded to the gateway ------------------------------------

let hookServer: NetServer | null = null;

function startHookServer() {
    if (hookServer) return;
    if (claudePid === null) {
        log("no claude pid found: status from hooks is off");
        return;
    }
    const path = socketPath(STATE_DIR, claudePid);
    if (process.platform === "win32") {
        // A named pipe has no file; an empty marker tells the hooks that a session is listening.
        const marker = pipeMarkerPath(STATE_DIR, claudePid);
        mkdirSync(dirname(marker), { recursive: true });
        writeFileSync(marker, "");
    } else {
        mkdirSync(dirname(path), { recursive: true });
        rmSync(path, { force: true });
    }
    hookServer = createServer((sock) => {
        let buf = "";
        sock.on("data", (b) => {
            buf += b;
        });
        sock.on("end", () => {
            try {
                const event = JSON.parse(buf) as LocalHookEvent;
                if (event.pane) hookPane = event.pane;
                if (link.inCall())
                    link.send({ type: "hook", event: hookForGateway(event, prompts) });
            } catch (e) {
                log(`bad hook message: ${e}`);
            }
        });
        sock.on("error", () => {});
    });
    hookServer.listen(path);
}

function stopHookServer() {
    hookServer?.close();
    hookServer = null;
    if (claudePid === null) return;
    rmSync(
        process.platform === "win32"
            ? pipeMarkerPath(STATE_DIR, claudePid)
            : socketPath(STATE_DIR, claudePid),
        { force: true },
    );
}

// --- tools ---------------------------------------------------------------------------------------

function text(t: string, isError = false): ToolResult {
    return { content: [{ type: "text", text: t }], ...(isError ? { isError } : {}) };
}

function requireText(args: Record<string, unknown>, key: string, max: number): string {
    const v = args[key];
    if (typeof v !== "string" || !v.trim())
        throw new CallError(`${key} must be a non-empty string`);
    if (v.length > max)
        throw new CallError(
            `${key} is ${v.length} characters, more than the ${max} Vibecalling takes: say less, or split it.`,
        );
    return v;
}

function optionalBool(args: Record<string, unknown>, key: string): boolean | undefined {
    const v = args[key];
    if (v === undefined) return undefined;
    if (typeof v !== "boolean") throw new CallError(`${key} must be true or false`);
    return v;
}

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> {
    try {
        switch (name) {
            case "join_call":
                return text(await joinCall(typeof args.name === "string" ? args.name : undefined));
            case "leave_call":
                return text(await link.leave());
            case "speak":
                return text(
                    await link.request({
                        method: "speak",
                        text: requireText(args, "text", LIMITS.speak),
                    }),
                );
            case "reply":
                return text(
                    await link.request({
                        method: "reply",
                        text: requireText(args, "text", LIMITS.reply),
                        // Only a Discord message id: the gateway refuses the whole reply otherwise.
                        ...(typeof args.reply_to === "string" && /^\d{1,25}$/.test(args.reply_to)
                            ? { replyTo: args.reply_to }
                            : {}),
                    }),
                );
            case "set_voice":
                return text(
                    await link.request({
                        method: "setVoice",
                        voice: {
                            muted: optionalBool(args, "muted"),
                            deafened: optionalBool(args, "deafened"),
                        },
                    }),
                );
            default:
                return text(`Unknown tool ${name}`, true);
        }
    } catch (e) {
        if (e instanceof CallError || e instanceof ConfigError) return text(e.message, true);
        log(`${name} failed: ${e}`);
        return text(`${name} failed: ${(e as Error).message}`, true);
    }
}

function isPermissionRequest(p: Record<string, unknown>): p is PermissionRequest {
    return ["request_id", "tool_name", "description", "input_preview"].every(
        (k) => typeof p[k] === "string",
    );
}

// --- server --------------------------------------------------------------------------------------

function shutdown() {
    // Closed on purpose: the gateway ends this session's call at once.
    const wasInCall = link.inCall();
    link.close();
    stopHookServer();
    inbox.clear();
    setTimeout(() => process.exit(0), wasInCall ? 300 : 0);
}

/**
 * The owner's profile (their preferences for how Claude talks), read from the gateway as the server
 * starts, so Claude Code's initialize gets them in the instructions: at most PROFILE_TIMEOUT_MS
 * later, and without them when the gateway can't say. A changed profile reaches the next session.
 */
const profile: Promise<Profile> = (() => {
    try {
        const remote = loadRemote();
        return remote ? fetchProfile(remote, log) : Promise.resolve({});
    } catch {
        // Not set up right: join_call says what is missing.
        return Promise.resolve({});
    }
})();

let ownerName = "the owner";
// Vibecalling's voice performs audio tags.
const audioTags = true;
let language = "en";
try {
    const profile = loadProfile();
    ownerName = profile.ownerName ?? ownerName;
    language = profile.language;
} catch (e) {
    // Stay up so /call can explain what is missing instead of the server silently failing.
    log((e as Error).message);
}

const server = startRpcServer({
    name: "vibecalling",
    version: VERSION,
    instructions: profile.then((p) => instructions(ownerName, audioTags, language, p.instructions)),
    capabilities: {
        tools: {},
        experimental: {
            "claude/channel": {},
            // Only the owner's clicks are accepted, so Vibecalling may answer permission prompts.
            "claude/channel/permission": {},
        },
    },
    tools: TOOLS,
    callTool,
    onNotification: (method, params) => {
        if (method !== "notifications/claude/channel/permission_request") return;
        // Not in a call: the terminal handles the prompt alone.
        if (!link.inCall() || !isPermissionRequest(params)) return;
        prompts.set(params.request_id, params);
        link.send({ type: "permission_request", ...promptForGateway(params) });
    },
    onClose: shutdown,
    log,
});
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
