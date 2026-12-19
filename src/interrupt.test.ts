import { expect, test } from "bun:test";
import { answerInterrupt, interruptPane } from "./interrupt.ts";
import type { ToHub } from "./protocol.ts";

const log = () => {};

test("sends Escape to the pane with tmux", async () => {
    const calls: string[][] = [];
    const r = await interruptPane("%3", log, "darwin", (file, args, done) => {
        calls.push([file, ...args]);
        done(null);
    });
    expect(r).toEqual({ ok: true });
    expect(calls).toEqual([["tmux", "send-keys", "-t", "%3", "Escape"]]);
});

test("says why it can't: Windows, no tmux pane, tmux failing", async () => {
    const never = () => {
        throw new Error("must not run");
    };
    expect(await interruptPane("%3", log, "win32", never)).toEqual({
        ok: false,
        reason: "windows",
    });
    expect(await interruptPane(null, log, "linux", never)).toEqual({
        ok: false,
        reason: "no-tmux",
    });
    const failing = await interruptPane("%3", log, "linux", (_f, _a, done) =>
        done(new Error("no server")),
    );
    expect(failing).toEqual({ ok: false, reason: "failed" });
});

test("the session answers the gateway's interrupt with the outcome and the same id", async () => {
    const sent: ToHub[] = [];
    await answerInterrupt(
        7,
        (m) => sent.push(m),
        "%1",
        log,
        "linux",
        (_f, _a, done) => done(null),
    );
    await answerInterrupt(8, (m) => sent.push(m), null, log, "linux");
    expect(sent).toEqual([
        { type: "interrupted", id: 7, ok: true },
        { type: "interrupted", id: 8, ok: false, reason: "no-tmux" },
    ]);
});
