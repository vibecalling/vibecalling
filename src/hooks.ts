// Claude Code's hook events as the hook script hands them to this session's server, over a local
// socket, and what of them goes on to the gateway: a short label, never the tool's input (the
// contents of files written, whole commands...). Whether a finished tool call answers a permission
// prompt is decided here too, since only this machine sees the call's input.
import { type HookEvent, LIMITS, type PermissionRequest } from "./protocol.ts";

/** A hook event as the hook script reads it from Claude Code. Stays on this machine. */
export type LocalHookEvent = {
    event: HookEvent["event"];
    tool_name?: string;
    tool_input?: Record<string, unknown>;
    /** The tmux pane the session runs in, if any. */
    pane?: string;
};

const MAX_DETAIL = 80;

function clip(s: string): string {
    const one = s.replace(/\s+/g, " ").trim();
    return one.length > MAX_DETAIL ? `${one.slice(0, MAX_DETAIL - 1)}…` : one;
}

function basename(p: unknown): string | undefined {
    if (typeof p !== "string" || !p) return undefined;
    return p.split(/[/\\]/).filter(Boolean).pop() ?? p;
}

/**
 * The short label of a tool call that the chat's status line and a permission prompt's heading
 * show: a file's name, a command's description (or the command, cut short), a search pattern, an
 * agent's description. Undefined when there is nothing worth showing.
 */
export function toolDetail(name: string, input: Record<string, unknown> = {}): string | undefined {
    const str = (k: string) =>
        typeof input[k] === "string" && input[k] ? (input[k] as string) : undefined;
    switch (name) {
        case "Bash": {
            const command = str("command");
            const label = str("description") ?? (command ? `\`${command}\`` : undefined);
            return label && clip(label);
        }
        case "Read":
        case "Edit":
        case "MultiEdit":
        case "Write":
        case "NotebookEdit":
            return basename(input.file_path ?? input.notebook_path);
        case "Grep":
        case "Glob": {
            const pattern = str("pattern");
            return pattern && clip(pattern);
        }
        case "Agent":
        case "Task": {
            const description = str("description");
            return description && clip(description);
        }
        default:
            return undefined;
    }
}

/**
 * Whether a finished tool call is the one a permission prompt asked about: the same tool, and
 * input that starts with the prompt's preview (the tool's arguments as JSON, maybe cut short).
 * Matching the name alone would strip the buttons of a prompt still pending while a parallel call
 * of the same tool finishes.
 */
export function answersPrompt(prompt: PermissionRequest, e: LocalHookEvent): boolean {
    if (e.tool_name !== prompt.tool_name || !e.tool_input) return false;
    const squash = (t: string) => t.replace(/\s+/g, "");
    const preview = squash(prompt.input_preview).replace(/(…|\.\.\.)$/, "");
    return squash(JSON.stringify(e.tool_input)).startsWith(preview);
}

/**
 * What the gateway is told of a hook event. A finished call that answers one of `prompts` (asked
 * in the call and answered in the terminal) names it, and it is taken out of `prompts`; the end
 * of the turn clears them all.
 */
export function hookForGateway(
    e: LocalHookEvent,
    prompts: Map<string, PermissionRequest>,
): HookEvent {
    const detail =
        e.event === "PreToolUse" ? toolDetail(e.tool_name ?? "", e.tool_input) : undefined;
    let answers: string | undefined;
    if (e.event === "PostToolUse")
        for (const [id, prompt] of prompts)
            if (answersPrompt(prompt, e)) {
                prompts.delete(id);
                answers = id;
                break;
            }
    if (e.event === "Stop") prompts.clear();
    return {
        event: e.event,
        ...(e.tool_name ? { tool_name: e.tool_name.slice(0, LIMITS.detail) } : {}),
        ...(detail ? { detail } : {}),
        ...(answers ? { answers } : {}),
    };
}

/** A permission prompt cut to what the gateway takes, with its label. */
export function promptForGateway(p: PermissionRequest): {
    request: PermissionRequest;
    detail?: string;
} {
    let input: Record<string, unknown> = {};
    try {
        input = JSON.parse(p.input_preview);
    } catch {
        // Cut short: the label falls back to the tool's name.
    }
    const detail = toolDetail(p.tool_name, input);
    return {
        request: {
            request_id: p.request_id,
            tool_name: p.tool_name.slice(0, LIMITS.detail),
            description: p.description.slice(0, LIMITS.preview),
            input_preview: p.input_preview.slice(0, LIMITS.preview),
        },
        ...(detail ? { detail } : {}),
    };
}
