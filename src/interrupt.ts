// /stop: pressing Esc in the session's tmux pane, which interrupts what Claude is doing. The gateway
// asks for it over the link and the session does it on its own machine: the gateway never runs
// anything on its host.
import { execFile } from "node:child_process";
import type { InterruptResult, ToHub } from "./protocol.ts";

type Exec = (file: string, args: string[], done: (err: Error | null) => void) => void;

/** Sends Escape to `pane` with tmux. */
export function interruptPane(
    pane: string | null,
    log: (m: string) => void,
    platform: string = process.platform,
    exec: Exec = (file, args, done) => void execFile(file, args, (err) => done(err)),
): Promise<InterruptResult> {
    if (platform === "win32") return Promise.resolve({ ok: false, reason: "windows" });
    if (!pane) return Promise.resolve({ ok: false, reason: "no-tmux" });
    return new Promise((resolve) =>
        exec("tmux", ["send-keys", "-t", pane, "Escape"], (err) => {
            if (err) log(`tmux send-keys failed: ${err.message}`);
            resolve(err ? { ok: false, reason: "failed" } : { ok: true });
        }),
    );
}

/** The session's side of the gateway's "interrupt": Esc in its own pane, then the answer. */
export async function answerInterrupt(
    id: number,
    send: (m: ToHub) => void,
    pane: string | null,
    log: (m: string) => void,
    platform?: string,
    exec?: Exec,
): Promise<void> {
    const r = await interruptPane(pane, log, platform, exec);
    send({ type: "interrupted", id, ...r });
}
