import { afterEach, expect, test } from "bun:test";
import { CallError } from "./errors.ts";
import type { FromHub, ToHub } from "./protocol.ts";
import { connectRemote } from "./remote.ts";

type Ws = Bun.ServerWebSocket<null>;
let server: ReturnType<typeof Bun.serve> | null = null;
afterEach(() => {
    server?.stop(true);
    server = null;
});

function serve(handlers: { open?: (ws: Ws) => void; message?: (ws: Ws, m: string) => void }) {
    const seen: { auth: string | null; client: string | null } = { auth: null, client: null };
    server = Bun.serve<null>({
        port: 0,
        fetch(req, s) {
            seen.auth = req.headers.get("authorization");
            seen.client = req.headers.get("x-vibecalling-client");
            return s.upgrade(req, { data: null }) ? undefined : new Response("no", { status: 400 });
        },
        websocket: {
            open: (ws) => handlers.open?.(ws),
            message: (ws, m) => handlers.message?.(ws, String(m)),
        },
    });
    return { url: `ws://localhost:${server.port}/link`, seen };
}

const log = () => {};
const READY = JSON.stringify({ type: "ready", protocol: 1, audioTags: true } satisfies FromHub);

test("messages round-trip as JSON and carry the bearer token", async () => {
    const { url, seen } = serve({
        open: (ws) => ws.send(READY),
        message: (ws, m) => {
            const got = JSON.parse(m) as ToHub;
            expect(got.type).toBe("hook");
            ws.send(JSON.stringify({ type: "ended" } satisfies FromHub));
        },
    });
    const peer = await connectRemote({ gatewayUrl: url, token: "bs_test" }, log);
    const got = new Promise<FromHub>((r) => peer.onMessage(r));
    peer.send({ type: "hook", event: { kind: "stop" } } as unknown as ToHub);
    expect(await got).toEqual({ type: "ended" });
    expect(seen.auth).toBe("Bearer bs_test");
    expect(seen.client).toMatch(/^plugin\/\d+\.\d+\.\d+; protocol=2$/);
    expect(peer.ready).toEqual({ type: "ready", protocol: 1, audioTags: true });
    peer.close();
});

test("a refused token rejects with where to get a new one", async () => {
    const { url } = serve({ open: (ws) => ws.close(4001, "https://app.example") });
    const err = await connectRemote({ gatewayUrl: url, token: "bad" }, log).catch((e) => e);
    expect(err).toBeInstanceOf(CallError);
    expect(err.message).toContain("not valid");
    expect(err.message).toContain("https://app.example/settings");
});

test("a plugin too old for the gateway is told to update", async () => {
    const { url } = serve({ open: (ws) => ws.close(4004, "https://app.example") });
    const err = await connectRemote({ gatewayUrl: url, token: "t" }, log).catch((e) => e);
    expect(err.message).toContain("claude plugin update vibecalling@vibecalling");
});

test("an unreachable gateway says so", async () => {
    const err = await connectRemote({ gatewayUrl: "ws://localhost:1/link", token: "t" }, log).catch(
        (e) => e,
    );
    expect(err).toBeInstanceOf(CallError);
    expect(err.message).toContain("Can't reach Vibecalling's servers");
});

test("a close after open calls onClose once", async () => {
    let sock: Ws | null = null;
    const { url } = serve({
        open: (ws) => {
            ws.send(READY);
            sock = ws;
        },
    });
    const peer = await connectRemote({ gatewayUrl: url, token: "t" }, log);
    let closed = 0;
    peer.onClose(() => closed++);
    (sock as Ws | null)?.close(1000);
    await Bun.sleep(100);
    peer.close();
    await Bun.sleep(50);
    expect(closed).toBe(1);
});

test("a refusal that arrives late still carries its guidance", async () => {
    const { url } = serve({
        open: (ws) => {
            setTimeout(() => ws.close(4002, "https://app.example"), 400);
        },
    });
    const err = await connectRemote({ gatewayUrl: url, token: "t" }, log).catch((e) => e);
    expect(err).toBeInstanceOf(CallError);
    expect(err.message).toContain("plan is not active");
    expect(err.message).toContain("https://app.example/billing");
});

test("ready is consumed and later frames reach the handler", async () => {
    const { url } = serve({
        open: (ws) => {
            ws.send(READY);
            setTimeout(() => ws.send(JSON.stringify({ type: "ended" })), 50);
        },
    });
    const peer = await connectRemote({ gatewayUrl: url, token: "t" }, log);
    const got: FromHub[] = [];
    peer.onMessage((m) => got.push(m));
    await Bun.sleep(150);
    expect(got).toEqual([{ type: "ended" }]);
    peer.close();
});

test("a gateway that never says ready is unreachable after the timeout", async () => {
    const { url } = serve({});
    const err = await connectRemote({ gatewayUrl: url, token: "t" }, log, {
        readyTimeoutMs: 150,
    }).catch((e) => e);
    expect(err).toBeInstanceOf(CallError);
    expect(err.message).toContain("Can't reach Vibecalling's servers");
});

test("a live link pings the gateway, and the session id goes in its own header", async () => {
    let pings = 0;
    let session = "";
    server = Bun.serve<null>({
        port: 0,
        fetch(req, s) {
            session = req.headers.get("x-vibecalling-session") ?? "";
            return s.upgrade(req, { data: null }) ? undefined : new Response("no", { status: 400 });
        },
        websocket: {
            open: (ws) => void ws.send(READY),
            message: () => {},
            ping: () => {
                pings++;
            },
        },
    });
    const peer = await connectRemote(
        { gatewayUrl: `ws://localhost:${server.port}/link`, token: "t" },
        log,
        {
            sessionId: "session-1",
            heartbeat: { pingSeconds: 0.05, deadSeconds: 5 },
        },
    );
    let closed = false;
    peer.onClose(() => {
        closed = true;
    });
    await Bun.sleep(300);
    expect(pings).toBeGreaterThanOrEqual(3);
    expect(session).toBe("session-1");
    // The gateway answers every ping: the link stays up.
    expect(closed).toBe(false);
    peer.close();
});
