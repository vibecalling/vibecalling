// The plugin's settings, read from ~/.config/vibecalling/.env (plugin-spawned servers get no env of
// their own), with the real environment winning. The install command writes them: the gateway's
// address, the owner's token, and how Claude calls them and in what language.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export const CONFIG_DIR =
    process.env.VIBECALLING_CONFIG_DIR || join(homedir(), ".config", "vibecalling");
export const ENV_FILE = join(CONFIG_DIR, ".env");

/** Parses KEY=VALUE lines; ignores blanks, comments and malformed lines. */
export function parseEnv(text: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const line of text.split("\n")) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!m?.[1]) continue;
        out[m[1]] = (m[2] ?? "").replace(/^(['"])(.*)\1$/, "$2");
    }
    return out;
}

function readEnvFile(): Record<string, string> {
    try {
        return parseEnv(readFileSync(ENV_FILE, "utf8"));
    } catch {
        return {};
    }
}

export class ConfigError extends Error {
    override name = "ConfigError";
}

export type Remote = { gatewayUrl: string; token: string };

/**
 * The gateway to link to and the owner's token; null when neither is set (Vibecalling was never
 * installed here). One without the other is a mistake worth naming.
 */
export function loadRemote(
    env: Record<string, string | undefined> = process.env,
    file: Record<string, string> = readEnvFile(),
): Remote | null {
    const e = merged(env, file);
    const gatewayUrl = e.VIBECALLING_GATEWAY_URL?.trim();
    const token = e.VIBECALLING_TOKEN?.trim();
    if (!gatewayUrl && !token) return null;
    if (!gatewayUrl)
        throw new ConfigError(
            `VIBECALLING_TOKEN is set but VIBECALLING_GATEWAY_URL is missing: run the install command again, or fill it in in ${ENV_FILE}`,
        );
    if (!token)
        throw new ConfigError(
            `VIBECALLING_GATEWAY_URL is set but VIBECALLING_TOKEN is missing: run the install command again, or fill it in in ${ENV_FILE}`,
        );
    return { gatewayUrl, token };
}

/**
 * How Claude calls the owner, and their language. The install script writes both from the
 * Vibecalling profile; without a language it is English, Vibecalling's default.
 */
export function loadProfile(
    env: Record<string, string | undefined> = process.env,
    file: Record<string, string> = readEnvFile(),
): { ownerName?: string; language: string } {
    const e = merged(env, file);
    return {
        ...(e.VIBECALLING_OWNER_NAME?.trim() ? { ownerName: e.VIBECALLING_OWNER_NAME.trim() } : {}),
        language: e.VIBECALLING_LANGUAGE || "en",
    };
}

/** The env file and the environment as one, the environment winning. */
function merged(
    env: Record<string, string | undefined>,
    file: Record<string, string>,
): Record<string, string | undefined> {
    const out: Record<string, string | undefined> = { ...file };
    for (const [k, v] of Object.entries(env)) if (v !== undefined) out[k] = v;
    return out;
}
