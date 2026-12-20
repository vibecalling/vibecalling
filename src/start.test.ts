// The server as Claude Code starts it: the owner's preferences, read from a gateway, reach the
// instructions initialize answers with; a gateway that says nothing doesn't hold the start.
import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function initialize(gatewayUrl: string): Promise<{ instructions: string; ms: number }> {
    const dir = mkdtempSync(join(tmpdir(), "vibecalling-start-"));
    writeFileSync(
        join(dir, ".env"),
        `VIBECALLING_GATEWAY_URL=${gatewayUrl}\nVIBECALLING_TOKEN=vc_test\nVIBECALLING_OWNER_NAME=Anna\n`,
    );
    const started = Date.now();
    const proc = Bun.spawn(["bun", join(import.meta.dir, "main.ts")], {
        env: { ...process.env, VIBECALLING_CONFIG_DIR: dir, VIBECALLING_STATE_DIR: dir },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "ignore",
    });
    proc.stdin.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    await proc.stdin.flush();
    const reader = proc.stdout.getReader();
    let out = "";
    while (!out.includes("\n")) {
        const { value, done } = await reader.read();
        if (done) break;
        out += new TextDecoder().decode(value);
    }
    const ms = Date.now() - started;
    proc.kill();
    const line = out.split("\n")[0] ?? "{}";
    return { instructions: JSON.parse(line).result.instructions as string, ms };
}

test("initialize carries the preferences the gateway has for the token", async () => {
    let auth: string | null = null;
    const gateway = Bun.serve({
        port: 0,
        fetch(req) {
            auth = req.headers.get("authorization");
            return new URL(req.url).pathname === "/profile"
                ? Response.json({ instructions: "Call me boss." })
                : new Response("not found", { status: 404 });
        },
    });
    try {
        const { instructions } = await initialize(`ws://localhost:${gateway.port}/link`);
        expect(auth as string | null).toBe("Bearer vc_test");
        expect(instructions).toContain("Discord call with Anna");
        expect(instructions.endsWith("> Call me boss.")).toBe(true);
    } finally {
        gateway.stop(true);
    }
});

test("a gateway that never answers costs the start at most the timeout", async () => {
    const gateway = Bun.serve({ port: 0, fetch: () => new Promise<Response>(() => {}) });
    try {
        const { instructions, ms } = await initialize(`ws://localhost:${gateway.port}/link`);
        expect(instructions).toContain("## Controls");
        expect(instructions).not.toContain("preferences");
        expect(ms).toBeLessThan(4_000);
    } finally {
        gateway.stop(true);
    }
});
