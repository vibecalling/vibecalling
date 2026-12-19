// Which Claude Code session this process belongs to, and the runtime files. Every session starts
// its own Vibecalling server and hooks, which find each other through the session's claude pid.
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";

/** Runtime files: each session's hook socket (or, on Windows, its pipe marker). */
export const STATE_DIR =
    process.env.VIBECALLING_STATE_DIR ?? join(homedir(), ".local", "state", "vibecalling");

type ProcessInfo = { ppid: number; comm: string; args: string };

/** Reads the JSON that PowerShell prints for one Win32_Process; null if it is not one. */
export function parseWindowsProcess(out: string): ProcessInfo | null {
    try {
        const j = JSON.parse(out) as {
            ParentProcessId?: unknown;
            Name?: unknown;
            CommandLine?: unknown;
        };
        if (typeof j.ParentProcessId !== "number") return null;
        return {
            ppid: j.ParentProcessId,
            comm: typeof j.Name === "string" ? j.Name : "",
            args: typeof j.CommandLine === "string" ? j.CommandLine : "",
        };
    } catch {
        return null;
    }
}

/** The parent pid, command name and command line of a process, or null if it is gone. */
function inspect(pid: number, platform = process.platform): ProcessInfo | null {
    try {
        if (platform === "win32") {
            const out = execFileSync(
                "powershell",
                [
                    "-NoProfile",
                    "-Command",
                    `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}') | Select ParentProcessId,Name,CommandLine | ConvertTo-Json`,
                ],
                { encoding: "utf8" },
            ).trim();
            return parseWindowsProcess(out);
        }
        const out = execFileSync("ps", ["-o", "ppid=,comm=", "-p", String(pid)], {
            encoding: "utf8",
        }).trim();
        const m = out.match(/^(\d+)\s+(.*)$/);
        return m ? { ppid: Number(m[1]), comm: m[2] ?? "", args: "" } : null;
    } catch {
        return null;
    }
}

type ProcessRow = { pid: number; ppid: number; name: string };

/** Reads the JSON of `Get-CimInstance Win32_Process | ConvertTo-Json`: an array, or one object. */
export function parseWindowsProcessList(out: string): ProcessRow[] {
    try {
        const j = JSON.parse(out) as unknown;
        const rows = Array.isArray(j) ? j : [j];
        const list: ProcessRow[] = [];
        for (const r of rows as Record<string, unknown>[]) {
            if (typeof r?.ProcessId !== "number" || typeof r.ParentProcessId !== "number") continue;
            list.push({
                pid: r.ProcessId,
                ppid: r.ParentProcessId,
                name: typeof r.Name === "string" ? r.Name : "",
            });
        }
        return list;
    } catch {
        return [];
    }
}

const isClaudeName = (name: string) =>
    name
        .split(/[/\\]/)
        .pop()
        ?.replace(/\.exe$/i, "") === "claude";

/** The nearest ancestor of `start` (not `start` itself) named claude, walking an in-memory list. */
export function claudeAncestor(procs: ProcessRow[], start: number): number | null {
    const byPid = new Map(procs.map((p) => [p.pid, p]));
    let pid = start;
    for (let i = 0; i < 12 && pid > 1; i++) {
        const p = byPid.get(pid);
        if (!p) return null;
        if (i > 0 && isClaudeName(p.name)) return pid;
        pid = p.ppid;
    }
    return null;
}

/** Every process in one PowerShell call, so the walk costs one spawn, not one per level. */
function listWindowsProcesses(): ProcessRow[] {
    try {
        return parseWindowsProcessList(
            execFileSync(
                "powershell",
                [
                    "-NoProfile",
                    "-Command",
                    "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name | ConvertTo-Json -Compress",
                ],
                { encoding: "utf8" },
            ).trim(),
        );
    } catch {
        return [];
    }
}

/** The runtime marker that says a session on Windows is listening on its pipe. */
export function pipeMarkerPath(stateDir: string, claudePid: number): string {
    return join(stateDir, "s", `${claudePid}.pipe`);
}

/**
 * The pid of the claude process this one runs under: CLAUDE_PID when Claude Code sets it, else
 * the nearest ancestor named `claude`. Null when there is none.
 */
export function findClaudePid(
    env = process.env,
    start = process.pid,
    platform = process.platform,
): number | null {
    if (env.CLAUDE_PID && /^\d+$/.test(env.CLAUDE_PID)) return Number(env.CLAUDE_PID);
    if (platform === "win32") return claudeAncestor(listWindowsProcesses(), start);
    let pid = start;
    for (let i = 0; i < 12 && pid > 1; i++) {
        const p = inspect(pid);
        if (!p) return null;
        if (i > 0 && isClaudeName(p.comm)) return pid;
        pid = p.ppid;
    }
    return null;
}

/** Where a session's Vibecalling server listens for its hooks. */
export function socketPath(
    stateDir: string,
    claudePid: number,
    platform = process.platform,
): string {
    if (platform === "win32") return `\\\\.\\pipe\\vibecalling-${claudePid}`;
    return join(stateDir, "s", `${claudePid}.sock`);
}

/** The full command line of a process, or null if it is gone or the lookup fails. */
export function commandLine(pid: number, platform = process.platform): string | null {
    if (platform === "win32") return inspect(pid, platform)?.args ?? null;
    try {
        return execFileSync("ps", ["-ww", "-o", "args=", "-p", String(pid)], {
            encoding: "utf8",
        }).trim();
    } catch {
        return null;
    }
}

/**
 * Whether a claude command line loads Vibecalling as a channel, with --channels or the development flag.
 * Without it Claude Code still starts Vibecalling's tools but drops its events, silently: Claude could
 * talk but never hear the owner.
 */
export function loadsVibecallingChannel(args: string): boolean {
    return /(?:^|\s)--(?:channels|dangerously-load-development-channels)(?:=|\s+)(?:[^-\s]\S*\s+)*?(?:[^-\s]\S*,)?plugin:vibecalling@/.test(
        args,
    );
}
