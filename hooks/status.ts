// Hook: forwards Claude Code's progress (prompt, tool calls, stop) to this session's Vibecalling server,
// which shows it in the call's chat. Silent and instant when the session is not in a call.
import { existsSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import { join } from "node:path";
import type { LocalHookEvent } from "../src/hooks.ts";
import { findClaudePid, STATE_DIR, socketPath } from "../src/session.ts";

const input = JSON.parse((await Bun.stdin.text()) || "{}") as {
    hook_event_name?: LocalHookEvent["event"];
    tool_name?: string;
    tool_input?: Record<string, unknown>;
};

// On Windows finding the session costs a PowerShell call: skip it when no session is in a call.
if (process.platform === "win32") {
    try {
        if (!readdirSync(join(STATE_DIR, "s")).some((f) => f.endsWith(".pipe"))) process.exit(0);
    } catch {
        process.exit(0);
    }
}

const pid = findClaudePid();
const path = pid === null ? null : socketPath(STATE_DIR, pid);
// A Windows named pipe is not a file to look for: connecting tells.
if (!path || (process.platform !== "win32" && !existsSync(path)) || !input.hook_event_name)
    process.exit(0);

const event: LocalHookEvent = {
    event: input.hook_event_name,
    ...(input.tool_name ? { tool_name: input.tool_name } : {}),
    ...(input.tool_input ? { tool_input: input.tool_input } : {}),
    ...(process.env.TMUX_PANE ? { pane: process.env.TMUX_PANE } : {}),
};

const sock = connect(path);
const done = () => process.exit(0);
setTimeout(done, 500);
sock.on("error", done);
sock.on("close", done);
sock.end(JSON.stringify(event));
