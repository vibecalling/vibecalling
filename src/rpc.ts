// A minimal MCP server over stdio (newline-delimited JSON-RPC). Vibecalling needs only initialize,
// tools and notifications; the official SDK plus zod would add ~40 MB to a process that every
// Claude session starts and most leave idle. It negotiates the same protocol versions as SDK 1.x:
// Claude Code registers channels only on those, not on the newer revisions SDK 2.x speaks.
import { createInterface } from "node:readline";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05", "2024-10-07"];
const LATEST_VERSION = "2025-11-25";

type Json = Record<string, unknown>;
type Message = { jsonrpc: "2.0"; id?: string | number; method?: string; params?: Json };

export type ToolResult = { content: { type: "text"; text: string }[]; isError?: boolean };

export type RpcServerOptions = {
    name: string;
    version: string;
    /**
     * The server instructions; a promise holds the answer to initialize until it settles, so it
     * must settle quickly (the profile read has its own short timeout).
     */
    instructions: string | Promise<string>;
    capabilities: Json;
    tools: unknown[];
    /** `progress` tells the client how a slow call is going, when it asked to know. */
    callTool: (
        name: string,
        args: Json,
        progress: (message: string) => void,
    ) => Promise<ToolResult>;
    onNotification: (method: string, params: Json) => void;
    onClose: () => void;
    log: (msg: string) => void;
    input?: NodeJS.ReadableStream;
    output?: { write: (s: string) => unknown };
};

/** The protocol version to answer an initialize request with. */
export function negotiate(requested: unknown): string {
    return typeof requested === "string" && SUPPORTED_VERSIONS.includes(requested)
        ? requested
        : LATEST_VERSION;
}

export function startRpcServer(o: RpcServerOptions) {
    const out = o.output ?? process.stdout;
    const send = (m: Json) => out.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);

    async function handleRequest(id: string | number, method: string, params: Json) {
        switch (method) {
            case "initialize":
                return send({
                    id,
                    result: {
                        protocolVersion: negotiate(params.protocolVersion),
                        capabilities: o.capabilities,
                        serverInfo: { name: o.name, version: o.version },
                        instructions: await o.instructions,
                    },
                });
            case "ping":
                return send({ id, result: {} });
            case "tools/list":
                return send({ id, result: { tools: o.tools } });
            case "tools/call": {
                const name = String(params.name ?? "");
                const args = (params.arguments ?? {}) as Json;
                const token = (params._meta as Json | undefined)?.progressToken;
                let step = 0;
                const progress = (message: string) => {
                    if (token === undefined) return;
                    send({
                        method: "notifications/progress",
                        params: { progressToken: token, progress: ++step, message },
                    });
                };
                return send({ id, result: await o.callTool(name, args, progress) });
            }
            default:
                return send({
                    id,
                    error: { code: -32601, message: `Method not found: ${method}` },
                });
        }
    }

    const lines = createInterface({ input: o.input ?? process.stdin });
    lines.on("line", (line) => {
        if (!line.trim()) return;
        let m: Message;
        try {
            m = JSON.parse(line) as Message;
        } catch {
            return send({ id: null, error: { code: -32700, message: "Parse error" } });
        }
        if (!m.method) return; // A response to something we never ask.
        if (m.id === undefined) {
            o.onNotification(m.method, m.params ?? {});
            return;
        }
        const id = m.id;
        handleRequest(id, m.method, m.params ?? {}).catch((e) => {
            o.log(`${m.method} failed: ${e}`);
            send({ id, error: { code: -32603, message: String((e as Error).message ?? e) } });
        });
    });
    lines.on("close", o.onClose);

    return {
        notify(method: string, params: Json) {
            send({ method, params });
        },
    };
}
