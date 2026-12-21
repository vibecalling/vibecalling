import { expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { negotiate, startRpcServer } from "./rpc.ts";

test("answers with the requested protocol version only when SDK 1.x would", () => {
    expect(negotiate("2025-06-18")).toBe("2025-06-18");
    expect(negotiate("2026-07-28")).toBe("2025-11-25");
});

test("serves initialize and tool calls, and routes notifications", async () => {
    const input = new PassThrough();
    const written: string[] = [];
    const seen: string[] = [];
    startRpcServer({
        name: "t",
        version: "1",
        instructions: "i",
        capabilities: { experimental: { "claude/channel": {} } },
        tools: [],
        callTool: async (name) => ({ content: [{ type: "text", text: `called ${name}` }] }),
        onNotification: (m) => seen.push(m),
        onClose: () => {},
        log: () => {},
        input,
        output: { write: (s) => written.push(s) },
    });
    input.write(
        '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}\n',
    );
    input.write(
        '{"jsonrpc":"2.0","method":"notifications/claude/channel/permission_request","params":{}}\n',
    );
    input.write('{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"speak"}}\n');
    await Bun.sleep(20);
    const [init, call] = written.map((w) => JSON.parse(w));
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.capabilities.experimental["claude/channel"]).toEqual({});
    expect(call.result.content[0].text).toBe("called speak");
    expect(seen).toEqual(["notifications/claude/channel/permission_request"]);
});

test("holds initialize's answer until instructions given as a promise settle", async () => {
    const input = new PassThrough();
    const written: string[] = [];
    let settle: (s: string) => void = () => {};
    startRpcServer({
        name: "t",
        version: "1",
        instructions: new Promise<string>((r) => {
            settle = r;
        }),
        capabilities: {},
        tools: [],
        callTool: async () => ({ content: [] }),
        onNotification: () => {},
        onClose: () => {},
        log: () => {},
        input,
        output: { write: (s) => written.push(s) },
    });
    input.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    await Bun.sleep(20);
    expect(written).toEqual([]);
    settle("with the owner's preferences");
    await Bun.sleep(20);
    expect(JSON.parse(written[0] ?? "{}").result.instructions).toBe("with the owner's preferences");
});
