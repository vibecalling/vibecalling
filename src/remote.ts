// The link to the hosted Vibecalling gateway: one JSON message per WebSocket frame, authenticated with
// the owner's token. Uses Bun's global WebSocket, so the idle server gains no dependency.
import type { Remote } from "./config.ts";
import { CallError } from "./errors.ts";
import {
    CLIENT_HEADER,
    CLOSE,
    type FromHub,
    HEARTBEAT,
    type LinkPeer,
    PROTOCOL_VERSION,
    SESSION_HEADER,
    type ToHub,
} from "./protocol.ts";
import { VERSION } from "./version.ts";

type Ready = Extract<FromHub, { type: "ready" }>;

/** The link once the gateway has accepted it, with what it said when it did. */
export type RemoteLink = LinkPeer<ToHub, FromHub> & { readonly ready: Ready };

/**
 * The gateway refused the link, or couldn't be reached (`final` false): trying again later may work.
 * A final refusal needs the owner to fix something first.
 */
export class LinkRefused extends CallError {
    final: boolean;
    constructor(message: string, final: boolean) {
        super(message);
        this.final = final;
    }
}

/** What went wrong, from the close code; the server puts its app's address in the close reason. */
function closeError(code: number, reason: string): LinkRefused {
    const app = reason.replace(/\/+$/, "");
    const refused = (message: string) => new LinkRefused(message, true);
    switch (code) {
        case CLOSE.TOKEN:
            return refused(
                `Your Vibecalling token is not valid. Get a new one at ${app}/settings and run the install command again.`,
            );
        case CLOSE.PLAN:
            return refused(
                `Your Vibecalling plan is not active (trial ended or payment failed). Check ${app}/billing.`,
            );
        case CLOSE.SERVER:
            return refused(
                `Vibecalling is not in a Discord server of yours yet. Add it at ${app}/onboarding.`,
            );
        case CLOSE.CLIENT_TOO_OLD:
            return refused(
                "This Vibecalling plugin is too old for Vibecalling's servers. Update it with `claude plugin update vibecalling@vibecalling`, restart Claude Code, then /vibecalling:call again.",
            );
        case CLOSE.TOO_MANY:
            return refused(
                "Too many Claude sessions are in a Vibecalling call on this account: end one (/vibecalling:hangup) and try again.",
            );
        default:
            return unreachable();
    }
}

const unreachable = () =>
    new LinkRefused(
        "Can't reach Vibecalling's servers right now: try /vibecalling:call again in a minute.",
        false,
    );

const READY_TIMEOUT_MS = 15_000;

/** Bun's WebSocket client: it can ping, hears pings and pongs, and can drop a link at once. */
type BunWebSocket = WebSocket & { ping(): void; terminate(): void };

/**
 * Links to the gateway. The gateway can only refuse with a close code once the socket is open, so
 * the link counts as up when it sends {type:"ready"} after authenticating: a close before that is
 * the refusal (mapped from its code), and silence for `readyTimeoutMs` is an unreachable gateway.
 * Once up, the link pings the gateway (HEARTBEAT): heard from by nothing for `deadSeconds`, it is
 * dropped and reported closed with 1006, since a cut network closes nothing on its own.
 */
export function connectRemote(
    r: Remote,
    log: (m: string) => void,
    o: {
        /** Sent in SESSION_HEADER, so this link replaces one the gateway still holds for it. */
        sessionId?: string;
        readyTimeoutMs?: number;
        heartbeat?: { pingSeconds: number; deadSeconds: number };
    } = {},
): Promise<RemoteLink> {
    const readyTimeoutMs = o.readyTimeoutMs ?? READY_TIMEOUT_MS;
    const heartbeat = o.heartbeat ?? HEARTBEAT;
    return new Promise((resolve, reject) => {
        let ws: BunWebSocket;
        try {
            // Bun's WebSocket takes `{ headers }` as its second argument; the DOM type lacks it.
            ws = new WebSocket(r.gatewayUrl, {
                headers: {
                    Authorization: `Bearer ${r.token}`,
                    [CLIENT_HEADER]: `plugin/${VERSION}; protocol=${PROTOCOL_VERSION}`,
                    ...(o.sessionId ? { [SESSION_HEADER]: o.sessionId } : {}),
                },
            } as unknown as string[]) as BunWebSocket;
        } catch (e) {
            log(`bad gateway url: ${e}`);
            return reject(unreachable());
        }
        let ready: Ready | null = null;
        let settled = false;
        let onMessage: (m: FromHub) => void = () => {};
        let onClose: (code: number) => void = () => {};
        let closedFired = false;
        /** When the gateway was last heard from (any frame, ping or pong). */
        let heard = Date.now();
        let pinger: ReturnType<typeof setInterval> | null = null;
        const hear = () => {
            heard = Date.now();
        };
        ws.addEventListener("ping", hear);
        ws.addEventListener("pong", hear);
        function fireClose(code: number) {
            if (pinger) clearInterval(pinger);
            pinger = null;
            if (closedFired) return;
            closedFired = true;
            onClose(code);
        }
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            ws.close();
            reject(unreachable());
        }, readyTimeoutMs);
        const peer: RemoteLink = {
            get ready() {
                return ready as Ready;
            },
            send: (m) => {
                if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
            },
            close: () => ws.close(1000),
            onMessage: (h) => {
                onMessage = h;
            },
            onClose: (h) => {
                onClose = h;
            },
        };
        ws.addEventListener("message", (ev) => {
            hear();
            let m: FromHub;
            try {
                m = JSON.parse(String(ev.data)) as FromHub;
            } catch (e) {
                log(`bad message: ${e}`);
                return;
            }
            if (!ready) {
                if (m.type !== "ready" || settled) return;
                ready = m;
                settled = true;
                clearTimeout(timer);
                pinger = setInterval(() => {
                    if (Date.now() - heard < heartbeat.deadSeconds * 1000) {
                        if (ws.readyState === WebSocket.OPEN) ws.ping();
                        return;
                    }
                    log(`link: nothing from the gateway for ${heartbeat.deadSeconds} s, dropped`);
                    // Its close event may never come (the network is cut): report it now.
                    fireClose(1006);
                    ws.terminate();
                }, heartbeat.pingSeconds * 1000);
                resolve(peer);
                return;
            }
            if (m.type !== "ready") onMessage(m);
        });
        ws.addEventListener("error", () => {});
        ws.addEventListener("close", (ev) => {
            clearTimeout(timer);
            if (!ready) {
                if (!settled) {
                    settled = true;
                    reject(closeError(ev.code, ev.reason));
                }
                return;
            }
            fireClose(ev.code);
        });
    });
}
