// This session's link to the gateway, while it is in a call: joining, the requests Claude's tools
// make, and taking the call back after the connection drops. A drop is not the end of the call:
// the gateway holds it for a few minutes (RESUME.graceSeconds), and the link reconnects on its own
// and joins again with the same session id. Claude hears about it once: when the call is back, or
// when it is lost for good.
import { randomUUID } from "node:crypto";
import { CallError } from "./errors.ts";
import {
    CLOSE,
    type FromHub,
    RESUMABLE_CLOSE,
    RESUME,
    type Request,
    type ToHub,
} from "./protocol.ts";
import { LinkRefused, type RemoteLink } from "./remote.ts";

type Response = Extract<FromHub, { type: "response" }>;
type Pending = { resolve: (r: Response) => void; reject: (e: Error) => void };

export type SessionLink = {
    /** Joins the call (linking first), or says it is already in one. */
    join(name: string): Promise<string>;
    /** Leaves the call and closes the link. */
    leave(): Promise<string>;
    /** A request of Claude's tools to the call. */
    request(r: Request): Promise<string>;
    /** A frame that needs no answer; dropped while the link is down. */
    send(m: ToHub): void;
    /** Closes the link on purpose: the gateway ends the call at once. */
    close(): void;
    /** Whether the session is in a call (reconnecting counts). */
    inCall(): boolean;
    /** What the gateway said when it accepted the current link. */
    ready(): RemoteLink["ready"] | null;
};

export function createSessionLink(o: {
    /** Links to the gateway, as this session (`sessionId`: see SESSION_HEADER). */
    connect: (sessionId: string) => Promise<RemoteLink>;
    /** Every frame that is not a response: notify, permission, interrupt. */
    onMessage: (m: FromHub, link: RemoteLink) => void;
    /** Tells Claude something about the call, as a state event. */
    tell: (content: string) => void;
    /** The call started, or ended (whichever way). */
    onCall: (inCall: boolean) => void;
    log: (m: string) => void;
    sleep?: (ms: number) => Promise<void>;
    /** Waits between tries; the last one repeats until RESUME.graceSeconds have passed. */
    backoffSeconds?: readonly number[];
    now?: () => number;
    /** 0 to 1, for the jitter. */
    random?: () => number;
    sessionId?: string;
}): SessionLink {
    const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
    const backoff = o.backoffSeconds ?? RESUME.backoffSeconds;
    const now = o.now ?? Date.now;
    const random = o.random ?? Math.random;
    /** For the whole life of this server: the gateway knows the session's call by it. */
    const sessionId = o.sessionId ?? randomUUID();
    let link: RemoteLink | null = null;
    /** The call: its channel name as joined, and the channel it is in. */
    let call: { name: string; channelId?: string } | null = null;
    let reconnecting = false;
    /** The current link is being closed on purpose: its close is no drop. */
    let closing = false;
    let joining = false;
    let nextId = 1;
    const pending = new Map<number, Pending>();

    function wire(l: RemoteLink) {
        link = l;
        closing = false;
        l.onMessage((m) => {
            if (m.type === "response") {
                const p = pending.get(m.id);
                pending.delete(m.id);
                if (!p) return;
                if (m.error === undefined) p.resolve(m);
                else p.reject(m.expected ? new CallError(m.error) : new Error(m.error));
                return;
            }
            if (m.type === "ended") {
                // The call ended from Discord or the gateway; Claude was told by a state event.
                closeOnPurpose();
                endCall();
                return;
            }
            o.onMessage(m, l);
        });
        l.onClose((code) => {
            if (link !== l) return;
            link = null;
            const onPurpose = closing;
            closing = false;
            for (const p of pending.values())
                p.reject(
                    new CallError(
                        "The connection to Vibecalling dropped: it is reconnecting, try again in a few seconds.",
                    ),
                );
            pending.clear();
            if (onPurpose || !call || reconnecting) return;
            if (RESUMABLE_CLOSE.includes(code)) {
                o.log(`link dropped (${code}): reconnecting`);
                void reconnect();
                return;
            }
            o.log(`link closed (${code})`);
            lose(
                code === CLOSE.TOO_MANY
                    ? "The call ended: this session sent Vibecalling too much too fast. You are not in a call; join_call rejoins it."
                    : "The call dropped: the connection to Vibecalling was lost. You are not in a call; join_call rejoins it.",
            );
        });
    }

    function closeOnPurpose() {
        const l = link;
        if (!l) return;
        closing = true;
        l.close();
    }

    function endCall() {
        if (!call) return;
        call = null;
        o.onCall(false);
    }

    /** The call is gone for good: Claude must never believe it is still in one. */
    function lose(why: string) {
        endCall();
        o.tell(why);
    }

    function ask(r: Request): Promise<Response> {
        const l = link;
        if (!l)
            return Promise.reject(
                new CallError(
                    reconnecting
                        ? "The connection to Vibecalling dropped a moment ago and is coming back: try again in a few seconds."
                        : "Not in a call.",
                ),
            );
        const id = nextId++;
        return new Promise((resolve, reject) => {
            pending.set(id, { resolve, reject });
            l.send({ type: "request", id, ...r } as ToHub);
        });
    }

    /** The wait before try `n` (from 0), in ms, jittered. */
    function waitBefore(n: number): number {
        const seconds = backoff[Math.min(n, backoff.length - 1)] ?? 1;
        return seconds * 1000 * (1 + RESUME.jitter * (2 * random() - 1));
    }

    async function reconnect() {
        reconnecting = true;
        // By the clock, not by a number of tries: one against a network that swallows it takes long.
        const until = now() + RESUME.graceSeconds * 1000;
        try {
            for (let n = 0; ; n++) {
                const wait = waitBefore(n);
                if (now() + wait > until) break;
                await sleep(wait);
                if (!call) return; // Left meanwhile.
                let l: RemoteLink;
                try {
                    l = await o.connect(sessionId);
                } catch (e) {
                    if (e instanceof LinkRefused && e.final)
                        return lose(`The call dropped and could not be taken back: ${e.message}`);
                    continue;
                }
                if (!call) {
                    l.close();
                    return;
                }
                wire(l);
                let r: Response;
                try {
                    r = await ask({
                        method: "join",
                        name: call.name,
                        sessionId,
                        ...(call.channelId ? { resume: { channelId: call.channelId } } : {}),
                    });
                } catch (e) {
                    if (link === l && e instanceof CallError) {
                        // The gateway answered: the call ended while this session was away.
                        closeOnPurpose();
                        return lose(e.message);
                    }
                    // The new link dropped too, or the gateway failed: never leave it open, or
                    // each try would hold one more of the account's sessions.
                    if (link === l) closeOnPurpose();
                    continue;
                }
                if (!call) {
                    // Left while the join was on its way: leave again.
                    await ask({ method: "leave" }).catch(() => {});
                    closeOnPurpose();
                    return;
                }
                call.channelId = r.channelId ?? call.channelId;
                o.log("link back");
                o.tell(
                    `The connection to Vibecalling dropped for a moment and is back. ${r.result ?? ""}`.trim(),
                );
                return;
            }
            lose(
                "The call dropped: the connection to Vibecalling was lost and could not be restored. You are not in a call; join_call rejoins it.",
            );
        } finally {
            reconnecting = false;
        }
    }

    async function join(name: string): Promise<string> {
        if (reconnecting)
            throw new CallError(
                "The connection to Vibecalling dropped a moment ago and is coming back: wait a few seconds.",
            );
        if (joining)
            throw new CallError("Already joining the call: wait for that join_call to finish.");
        joining = true;
        try {
            // A link being closed (just after a leave) drops what is sent on it: link afresh.
            if (!link || closing) wire(await o.connect(sessionId));
            const l = link;
            try {
                const r = await ask({ method: "join", name, sessionId });
                if (!call) {
                    call = { name, ...(r.channelId ? { channelId: r.channelId } : {}) };
                    o.onCall(true);
                }
                return r.result ?? "";
            } catch (e) {
                // A failed join is reported by its own result, not as a dropped call.
                if (link === l && !call) closeOnPurpose();
                throw e;
            }
        } finally {
            joining = false;
        }
    }

    async function leave(): Promise<string> {
        if (!call) return "Not in a call.";
        if (!link) {
            // Reconnecting: the gateway ends the held call when its grace runs out.
            endCall();
            return "Left the call.";
        }
        const r = await ask({ method: "leave" });
        endCall();
        closeOnPurpose();
        return r.result ?? "";
    }

    return {
        join,
        leave,
        request: async (r) => (await ask(r)).result ?? "",
        send: (m) => link?.send(m),
        close: () => {
            endCall();
            closeOnPurpose();
        },
        inCall: () => call !== null,
        ready: () => link?.ready ?? null,
    };
}
