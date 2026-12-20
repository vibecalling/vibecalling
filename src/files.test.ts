import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInbox, safeName, sweepStale } from "./files.ts";
import { LIMITS } from "./protocol.ts";

const made: string[] = [];
function scratch(): string {
    const d = mkdtempSync(join(tmpdir(), "vibecalling-test-"));
    made.push(d);
    return d;
}
afterEach(() => {
    for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const b64 = (s: string | Uint8Array) => Buffer.from(s).toString("base64");

function inbox(parent = scratch()) {
    const logs: string[] = [];
    return { box: createInbox({ parent, log: (m) => logs.push(m) }), logs, parent };
}

test("saves an attachment's pieces in a private file and points Claude to it", () => {
    const { box } = inbox();
    box.piece({ id: "a1", data: b64("hello ") });
    box.piece({ id: "a1", data: b64("world") });
    const content = box.deliver("look at this", [
        { id: "a1", name: "notes.txt", contentType: "text/plain", size: 11 },
    ]);
    const path = /\[attachment: (\S+) \(text\/plain, 11 B\)\]/.exec(content)?.[1];
    expect(content.startsWith("look at this\n")).toBe(true);
    expect(path).toBeDefined();
    expect(readFileSync(path as string, "utf8")).toBe("hello world");
    expect(statSync(path as string).mode & 0o777).toBe(0o600);
    expect(statSync(join(path as string, "..")).mode & 0o777).toBe(0o700);
});

test("an attachment-only message still says what came", () => {
    const { box } = inbox();
    box.piece({ id: "a1", data: b64(new Uint8Array(2048)) });
    const content = box.deliver("", [
        { id: "a1", name: "shot.png", contentType: "image/png", size: 2048 },
    ]);
    expect(content).toMatch(/^\[attachment: \S+shot\.png \(image\/png, 2 KB\)\]$/);
});

test("an attachment whose bytes did not all come is reported lost, not saved", () => {
    const { box } = inbox();
    box.piece({ id: "a1", data: b64("half") });
    const content = box.deliver("x", [
        { id: "a1", name: "shot.png", contentType: "image/png", size: 100 },
        { id: "a2", name: "other.png", contentType: "image/png", size: 5 },
    ]);
    expect(content).toBe(
        "x\n[attachment lost on the way: shot.png]\n[attachment lost on the way: other.png]",
    );
});

test("drops a file that grows past the limit, and forgets pieces nobody named", () => {
    const { box, logs } = inbox();
    const piece = b64(new Uint8Array(LIMITS.filePiece));
    for (let i = 0; i <= LIMITS.file / LIMITS.filePiece; i++) box.piece({ id: "big", data: piece });
    box.piece({ id: "stray", data: b64("x") });
    expect(
        box.deliver("", [
            { id: "big", name: "big.png", contentType: "image/png", size: LIMITS.file + 1 },
        ]),
    ).toBe("[attachment lost on the way: big.png]");
    expect(logs.some((l) => l.includes("too big"))).toBe(true);
    // The stray piece was dropped with the delivery: naming it later finds nothing.
    expect(
        box.deliver("", [{ id: "stray", name: "s.txt", contentType: "text/plain", size: 1 }]),
    ).toBe("[attachment lost on the way: s.txt]");
});

test("file names from Discord can't leave the directory or hide", () => {
    expect(safeName("../../etc/passwd")).toBe("passwd");
    expect(safeName("..\\..\\x.png")).toBe("x.png");
    expect(safeName(".bashrc")).toBe("bashrc");
    expect(safeName("my screen shot (1).png")).toBe("my_screen_shot_1_.png");
    expect(safeName("")).toBe("attachment");
    expect(safeName("...")).toBe("attachment");
    expect(safeName(`${"a".repeat(200)}.png`).length).toBeLessThanOrEqual(80);
    expect(safeName(`${"a".repeat(200)}.png`).endsWith(".png")).toBe(true);
});

test("two attachments with the same name don't overwrite each other", () => {
    const { box } = inbox();
    box.piece({ id: "a", data: b64("one") });
    box.piece({ id: "b", data: b64("two") });
    const content = box.deliver("", [
        { id: "a", name: "x.txt", contentType: "text/plain", size: 3 },
        { id: "b", name: "x.txt", contentType: "text/plain", size: 3 },
    ]);
    const paths = [...content.matchAll(/\[attachment: (\S+) /g)].map((m) => m[1] as string);
    expect(paths.length).toBe(2);
    expect(paths.map((p) => readFileSync(p, "utf8"))).toEqual(["one", "two"]);
});

test("clear removes this session's files", () => {
    const { box } = inbox();
    box.piece({ id: "a", data: b64("one") });
    const path = /\[attachment: (\S+) /.exec(
        box.deliver("", [{ id: "a", name: "x.txt", contentType: "text/plain", size: 3 }]),
    )?.[1] as string;
    box.clear();
    expect(() => statSync(path)).toThrow();
});

test("sweeps directories of sessions that died long ago, and keeps fresh ones", () => {
    const parent = scratch();
    const old = inbox(parent);
    old.box.piece({ id: "a", data: b64("one") });
    const oldPath = /\[attachment: (\S+) /.exec(
        old.box.deliver("", [{ id: "a", name: "x.txt", contentType: "text/plain", size: 3 }]),
    )?.[1] as string;
    const oldDir = join(oldPath, "..");
    const longAgo = new Date(Date.now() - 2 * 24 * 3600_000);
    utimesSync(oldDir, longAgo, longAgo);
    const fresh = inbox(parent);
    fresh.box.piece({ id: "a", data: b64("two") });
    const freshPath = /\[attachment: (\S+) /.exec(
        fresh.box.deliver("", [{ id: "a", name: "x.txt", contentType: "text/plain", size: 3 }]),
    )?.[1] as string;
    sweepStale(parent);
    expect(() => statSync(oldDir)).toThrow();
    expect(readFileSync(freshPath, "utf8")).toBe("two");
});
