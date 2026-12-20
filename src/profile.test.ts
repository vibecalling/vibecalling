import { expect, test } from "bun:test";
import { cleanInstructions, fetchProfile, profileUrl } from "./profile.ts";

const remote = { gatewayUrl: "wss://gw.vibecalling.app/link", token: "vc_secret" };
const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" },
    });

test("the profile lives on the gateway's host, over http(s)", () => {
    expect(profileUrl("wss://gw.vibecalling.app/link")).toBe("https://gw.vibecalling.app/profile");
    expect(profileUrl("ws://localhost:4103/link?x=1")).toBe("http://localhost:4103/profile");
    expect(profileUrl("https://gw.vibecalling.app/link")).toBeNull();
    expect(profileUrl("not a url")).toBeNull();
});

test("instructions keep their lines, lose control characters, and are cut to the limit", () => {
    expect(cleanInstructions("  Be brief.\r\nUse\taudio tags.\u0007\u202e  ")).toBe(
        "Be brief.\nUse audio tags.",
    );
    expect(cleanInstructions("x".repeat(600))).toHaveLength(500);
    expect(cleanInstructions("  \n ")).toBeUndefined();
    expect(cleanInstructions(42)).toBeUndefined();
});

test("reads the owner's instructions with the token as a bearer", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const profile = await fetchProfile(remote, () => {}, {
        fetch: async (url, init) => {
            seen = { url, init };
            return json({ instructions: "Be brief.", future: true });
        },
    });
    expect(profile).toEqual({ instructions: "Be brief." });
    const { url, init } = seen as unknown as { url: string; init: RequestInit };
    expect(url).toBe("https://gw.vibecalling.app/profile");
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer vc_secret");
    expect(headers["X-Vibecalling-Client"]).toMatch(/^plugin\/[\d.]+; protocol=\d+$/);
    expect(url).not.toContain("vc_secret");
});

test("starts without a profile when the gateway refuses, lacks the route or answers junk", async () => {
    const logs: string[] = [];
    const log = (m: string) => logs.push(m);
    for (const res of [
        json({ error: "bad-token" }, 401),
        new Response("not found", { status: 404 }),
        new Response("<html>", { status: 200 }),
        json(["not", "an", "object"]),
        json({ instructions: 7 }),
    ])
        expect(await fetchProfile(remote, log, { fetch: async () => res })).toEqual({});
    expect(logs.join("\n")).not.toContain("vc_secret");
});

test("never holds the start longer than its timeout", async () => {
    const started = Date.now();
    const profile = await fetchProfile(remote, () => {}, {
        timeoutMs: 50,
        fetch: (_url, init) =>
            new Promise((_resolve, reject) =>
                init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
            ),
    });
    expect(profile).toEqual({});
    expect(Date.now() - started).toBeLessThan(1_000);
});

test("an unreachable gateway is no profile, not an error", async () => {
    const profile = await fetchProfile(
        { gatewayUrl: "ws://127.0.0.1:9/link", token: "t" },
        () => {},
        { timeoutMs: 500 },
    );
    expect(profile).toEqual({});
});
