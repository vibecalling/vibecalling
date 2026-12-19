import { expect, test } from "bun:test";
import { CallError } from "./errors.ts";
import { createSessionLink } from "./link.ts";
import type { FromHub, ToHub } from "./protocol.ts";
import { LinkRefused, type RemoteLink } from "./remote.ts";

/** A gateway link that answers joins and leaves as `answer` says. */
function fakeLink(answer: (m: Extract<ToHub, { type: "request" }>) => FromHub | null) {
    let onMessage: (m: FromHub) => void = () => {};
    let onClose: (code: number) => void = () => {};
    const sent: ToHub[] = [];
    let closed = false;
    const l: RemoteLink & {
        sent: ToHub[];
        drop(code?: number): void;
        push(m: FromHub): void;
        closed(): boolean;
    } = {
        ready: { type: "ready", protocol: 1, audioTags: true },
        sent,
        closed: () => closed,
        send: (m) => {
            // Like a real WebSocket: nothing goes out once it is closing.
            if (closed) return;
            sent.push(m);
            if (m.type !== "request") return;
            const r = answer(m);
            if (r) queueMicrotask(() => onMessage(r));
        },
        close: () => {
            if (closed) return;
            closed = true;
            queueMicrotask(() => onClose(1000));
        },
        onMessage: (h) => {
            onMessage = h;
        },
        onClose: (h) => {
            onClose = h;
        },
        drop: (code = 1006) => {
            closed = true;
            onClose(code);
        },
        push: (m) => onMessage(m),
    };
    return l;
}

const ok =
    (channelId = "c1") =>
    (m: Extract<ToHub, { type: "request" }>): FromHub => ({
        type: "response",
        id: m.id,
        result: m.method === "join" ? `joined ${m.resume ? "again" : "fresh"}` : "ok",
        ...(m.method === "join" ? { channelId } : {}),
    });

function world(connects: (() => Promise<RemoteLink>)[]) {
    const told: string[] = [];
    const calls: boolean[] = [];
    const waits: number[] = [];
    let n = 0;
    const s = createSessionLink({
        connect: () => {
            const next = connects[Math.min(n++, connects.length - 1)];
            return next ? next() : Promise.reject(new Error("no more"));
        },
        onMessage: () => {},
        tell: (t) => void told.push(t),
        onCall: (c) => void calls.push(c),
        log: () => {},
        sleep: async (ms) => void waits.push(ms),
        sessionId: "session-1",
    });
    return { s, told, calls, waits, connects: () => n };
}

const tick = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

test("a dropped link reconnects and takes the call back in the same channel", async () => {
    const first = fakeLink(ok());
    const second = fakeLink(ok());
    const w = world([async () => first, async () => second]);
    expect(await w.s.join("proj")).toBe("joined fresh");
    expect(first.sent[0]).toMatchObject({ method: "join", name: "proj", sessionId: "session-1" });
    first.drop();
    await tick();
    expect(second.sent[0]).toMatchObject({
        method: "join",
        sessionId: "session-1",
        resume: { channelId: "c1" },
    });
    expect(w.told).toEqual([
        "The connection to Vibecalling dropped for a moment and is back. joined again",
    ]);
    expect(w.calls).toEqual([true]);
    expect(w.s.inCall()).toBe(true);
    expect(await w.s.request({ method: "speak", text: "hi" })).toBe("ok");
});

test("tools asked while reconnecting are told to wait, not that the call is over", async () => {
    let release: (l: RemoteLink) => void = () => {};
    const first = fakeLink(ok());
    const w = world([async () => first, () => new Promise((r) => (release = r))]);
    await w.s.join("proj");
    first.drop();
    await tick();
    const err = await w.s.request({ method: "speak", text: "hi" }).catch((e) => e);
    expect(err).toBeInstanceOf(CallError);
    expect(err.message).toContain("coming back");
    release(fakeLink(ok()));
    await tick();
    expect(w.s.inCall()).toBe(true);
});

test("a call that ended while away is lost, with the gateway's reason", async () => {
    const first = fakeLink(ok());
    const second = fakeLink((m) => ({
        type: "response",
        id: m.id,
        error: "The call ended while the connection to Vibecalling was down.",
        expected: true,
    }));
    const w = world([async () => first, async () => second]);
    await w.s.join("proj");
    first.drop();
    await tick();
    expect(w.told).toEqual(["The call ended while the connection to Vibecalling was down."]);
    expect(w.calls).toEqual([true, false]);
    expect(w.s.inCall()).toBe(false);
});

test("a gateway that never comes back: the waits back off, then the call is lost", async () => {
    const first = fakeLink(ok());
    const down = () => Promise.reject(new LinkRefused("can't reach", false));
    const w = world([async () => first, down]);
    await w.s.join("proj");
    first.drop(1012);
    await tick();
    expect(w.waits).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    expect(w.told).toEqual([expect.stringContaining("could not be restored")]);
    expect(w.s.inCall()).toBe(false);
});

test("a final refusal while reconnecting stops at once", async () => {
    const first = fakeLink(ok());
    const w = world([
        async () => first,
        () => Promise.reject(new LinkRefused("Your Vibecalling token is not valid.", true)),
    ]);
    await w.s.join("proj");
    first.drop();
    await tick();
    expect(w.connects()).toBe(2);
    expect(w.told).toEqual([expect.stringContaining("token is not valid")]);
});

test("closed on purpose or ended by the gateway: no reconnect and nothing more to say", async () => {
    const first = fakeLink(ok());
    const w = world([async () => first]);
    await w.s.join("proj");
    first.push({ type: "ended" });
    await tick();
    expect(w.s.inCall()).toBe(false);
    expect(w.connects()).toBe(1);
    expect(w.told).toEqual([]);

    const again = fakeLink(ok());
    const v = world([async () => again]);
    await v.s.join("proj");
    v.s.close();
    await tick();
    expect(v.connects()).toBe(1);
    expect(v.told).toEqual([]);
});

test("a refusal on a live link (too many frames) ends the call without reconnecting", async () => {
    const first = fakeLink(ok());
    const w = world([async () => first]);
    await w.s.join("proj");
    first.drop(4005);
    await tick();
    expect(w.connects()).toBe(1);
    expect(w.told).toEqual([expect.stringContaining("too much too fast")]);
});

test("joining right after leaving links afresh instead of using the closing link", async () => {
    const first = fakeLink(ok());
    const second = fakeLink(ok("c2"));
    const w = world([async () => first, async () => second]);
    await w.s.join("proj");
    // A real close takes a round trip: the link is still there, closing, when join_call comes.
    const close = first.close;
    first.close = () => setTimeout(close, 5);
    await w.s.leave();
    expect(await w.s.join("proj")).toBe("joined fresh");
    expect(w.connects()).toBe(2);
    expect(second.sent[0]).toMatchObject({ method: "join", sessionId: "session-1" });
});

test("a gateway failure on a reconnecting join closes that link before trying again", async () => {
    const first = fakeLink(ok());
    const failing = fakeLink((m) => ({ type: "response", id: m.id, error: "boom" }));
    const third = fakeLink(ok());
    const w = world([async () => first, async () => failing, async () => third]);
    await w.s.join("proj");
    first.drop();
    await tick();
    expect(failing.closed()).toBe(true);
    expect(w.connects()).toBe(3);
    expect(w.s.inCall()).toBe(true);
    expect(w.told).toEqual([expect.stringContaining("is back")]);
});
