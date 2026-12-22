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

/** What Claude Code puts in place of the middle of a long value it relays; `elide` does the same. */
const ELIDED = /⋯ (\d{1,9}) code points? elided ⋯/g;

/** Keeps `max` code points of a text, half from each end, and says between them how many are gone. */
function elide(text: string, max: number): string {
    const points = [...text];
    if (points.length <= max) return text;
    const head = Math.ceil(max / 2);
    const tail = points.length - (max - head);
    let gone = tail - head;
    // Claude Code may have cut the text already: what it took out counts too.
    for (const [marker, n] of points.slice(head, tail).join("").matchAll(ELIDED))
        gone += Number(n) - marker.length;
    return `${points.slice(0, head).join("")}⋯ ${gone} code points elided ⋯${points.slice(tail).join("")}`;
}

/** `render` with the largest cut that fits what the gateway takes, or null if not even `least` does. */
function fit(render: (max: number) => string, least = 0): string | null {
    let best = render(least);
    if (best.length > LIMITS.preview) return null;
    let low = least;
    let high: number = LIMITS.preview;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        const text = render(middle);
        if (text.length <= LIMITS.preview) {
            best = text;
            low = middle;
        } else high = middle - 1;
    }
    return best;
}

/** The characters of a JSON text, whatever its spacing and the order of its names. */
const characters = (json: string) => [...json.replace(/\s/g, "")].sort().join("");

/** Each argument keeps at least this much, or the preview is cut as one text. */
const ARGUMENT_MIN = 40;

/**
 * A preview within what the gateway takes. The end of a command matters as much as its beginning,
 * so each long argument loses its middle, never its end, and a long one can't push out another's.
 */
function fitPreview(preview: string): string {
    if (preview.length <= LIMITS.preview) return preview;
    let input: unknown;
    try {
        input = JSON.parse(preview);
        // Of two arguments with one name (Claude Code masks credentials in names), one is dropped.
        if (characters(JSON.stringify(input)) !== characters(preview)) input = undefined;
    } catch {
        // Not JSON as it came: cut as one text.
    }
    const cut = (value: unknown, max: number) => {
        const text = typeof value === "string" ? value : JSON.stringify(value);
        const short = elide(text, max);
        return short === text ? value : short;
    };
    const byArgument =
        input && typeof input === "object" && !Array.isArray(input)
            ? fit(
                  (max) =>
                      JSON.stringify(
                          Object.fromEntries(
                              Object.entries(input).map(([name, v]) => [name, cut(v, max)]),
                          ),
                      ),
                  ARGUMENT_MIN,
              )
            : null;
    return byArgument ?? fit((max) => elide(preview, max)) ?? "";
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
        // Not JSON: the label falls back to the tool's name.
    }
    const detail = toolDetail(p.tool_name, input);
    return {
        request: {
            request_id: p.request_id,
            tool_name: p.tool_name.slice(0, LIMITS.detail),
            description: fit((max) => elide(p.description, max)) ?? "",
            input_preview: fitPreview(p.input_preview),
        },
        ...(detail ? { detail } : {}),
    };
}
