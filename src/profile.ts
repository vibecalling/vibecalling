// The owner's profile, read from the gateway when the server starts: what Claude's instructions
// need before any call (the owner's own instructions for how Claude talks to them). Claude Code
// asks for the instructions at once, so the read is short and never fails the start: without an
// answer in time, the server starts without it.
import type { Remote } from "./config.ts";
import { CLIENT_HEADER, LIMITS, PROFILE_PATH, PROTOCOL_VERSION, type Profile } from "./protocol.ts";
import { VERSION } from "./version.ts";

/** How long the start waits for the profile. */
export const PROFILE_TIMEOUT_MS = 1_500;

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The profile's address on the gateway's host: `wss://gw.x/link` → `https://gw.x/profile`. */
export function profileUrl(gatewayUrl: string): string | null {
    try {
        const url = new URL(gatewayUrl);
        if (url.protocol !== "wss:" && url.protocol !== "ws:") return null;
        url.protocol = url.protocol === "wss:" ? "https:" : "http:";
        url.pathname = PROFILE_PATH;
        url.search = "";
        url.hash = "";
        return url.toString();
    } catch {
        return null;
    }
}

/**
 * The owner's instructions as Claude may read them: line breaks kept (as \n), tabs as spaces, other
 * control and format-breaking characters dropped, trimmed, at most LIMITS.instructions characters.
 * Empty is none.
 */
export function cleanInstructions(text: unknown): string | undefined {
    if (typeof text !== "string") return undefined;
    const clean = text
        .replace(/\r\n?/g, "\n")
        .replace(/\t/g, " ")
        .replace(
            // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it drops
            /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g,
            "",
        )
        .trim()
        .slice(0, LIMITS.instructions)
        .trim();
    return clean || undefined;
}

/**
 * Reads the profile; resolves within `timeoutMs` whatever happens, to an empty profile when the
 * gateway can't be reached, refuses the token, or answers something else.
 */
export async function fetchProfile(
    remote: Remote,
    log: (m: string) => void,
    o: { timeoutMs?: number; fetch?: Fetch } = {},
): Promise<Profile> {
    const url = profileUrl(remote.gatewayUrl);
    if (!url) return {};
    const fetch: Fetch = o.fetch ?? ((u, init) => globalThis.fetch(u, init));
    try {
        const res = await fetch(url, {
            headers: {
                Authorization: `Bearer ${remote.token}`,
                [CLIENT_HEADER]: `plugin/${VERSION}; protocol=${PROTOCOL_VERSION}`,
                Accept: "application/json",
            },
            signal: AbortSignal.timeout(o.timeoutMs ?? PROFILE_TIMEOUT_MS),
        });
        if (res.status !== 200) {
            log(`profile: the gateway answered ${res.status}, starting without it`);
            return {};
        }
        const body = (await res.json()) as unknown;
        const instructions =
            body && typeof body === "object"
                ? cleanInstructions((body as Record<string, unknown>).instructions)
                : undefined;
        return instructions ? { instructions } : {};
    } catch (e) {
        log(`profile: not read (${(e as Error).name}), starting without it`);
        return {};
    }
}
