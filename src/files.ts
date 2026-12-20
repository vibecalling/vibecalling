// The owner's chat attachments, as the gateway passes them on: their pieces are put together here
// and saved in a private directory of this session's own, and the event that mentions them tells
// Claude where they are, so it can read them. The plugin never fetches anything itself.
import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Attachment, LIMITS } from "./protocol.ts";

/** A session's files outlive it this long at most: the next session to start sweeps them. */
const STALE_MS = 24 * 3600_000;
/** Files being put together at once; more is a confused gateway, and is dropped. */
const OPEN_MAX = LIMITS.files * 2;
const NAME_MAX = 80;

/** A Discord file name as a safe file name: no directories, no leading dot, short. */
export function safeName(name: string): string {
    const base = name.split(/[\\/]/).at(-1) ?? "";
    const clean = base
        .replace(/[^\w.-]+/g, "_")
        .replace(/^[._]+/, "")
        .replace(/\.+$/, "");
    if (!clean) return "attachment";
    if (clean.length <= NAME_MAX) return clean;
    const ext = /\.\w{1,10}$/.exec(clean)?.[0] ?? "";
    return clean.slice(0, NAME_MAX - ext.length) + ext;
}

function humanSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Removes the directories of sessions that ended long ago without cleaning up (a crash). */
export function sweepStale(parent: string, now = Date.now()): void {
    let names: string[];
    try {
        names = readdirSync(parent);
    } catch {
        return;
    }
    for (const name of names) {
        const dir = join(parent, name);
        try {
            if (now - statSync(dir).mtimeMs > STALE_MS)
                rmSync(dir, { recursive: true, force: true });
        } catch {
            // Gone meanwhile, or not ours to remove.
        }
    }
}

export type Inbox = {
    /** One piece of an attachment's bytes, base64. */
    piece(m: { id: string; data: string }): void;
    /**
     * Saves the named attachments and returns the event's content with a line for each: where it
     * is, or that it was lost. Pieces of anything else are dropped.
     */
    deliver(content: string, files: Attachment[]): string;
    /** Removes this session's files (it is ending). */
    clear(): void;
};

/** `parent`: where every session's own directory goes (made private). */
export function createInbox(o: { parent: string; log: (m: string) => void }): Inbox {
    const open = new Map<string, { parts: Buffer[]; size: number; broken: boolean }>();
    let dir: string | null = null;
    let saved = 0;

    function ownDir(): string {
        if (dir) return dir;
        mkdirSync(o.parent, { recursive: true, mode: 0o700 });
        // mkdtemp makes it 0700, under a name nobody can guess or take first.
        dir = mkdtempSync(join(o.parent, "session-"));
        return dir;
    }

    function piece(m: { id: string; data: string }) {
        let f = open.get(m.id);
        if (!f) {
            if (open.size >= OPEN_MAX) return o.log("attachment: too many at once, dropped");
            f = { parts: [], size: 0, broken: false };
            open.set(m.id, f);
        }
        if (f.broken) return;
        const bytes = Buffer.from(m.data, "base64");
        f.size += bytes.length;
        if (f.size > LIMITS.file) {
            o.log("attachment: too big, dropped");
            f.broken = true;
            f.parts = [];
            return;
        }
        f.parts.push(bytes);
    }

    function save(a: Attachment): string | null {
        const f = open.get(a.id);
        if (!f || f.broken || f.size !== a.size) return null;
        try {
            const path = join(ownDir(), `${++saved}-${safeName(a.name)}`);
            writeFileSync(path, Buffer.concat(f.parts), { mode: 0o600, flag: "wx" });
            return path;
        } catch (e) {
            o.log(`attachment: could not save it: ${(e as Error).message}`);
            return null;
        }
    }

    function deliver(content: string, files: Attachment[]): string {
        const lines = files.slice(0, LIMITS.files).map((a) => {
            const path = save(a);
            return path
                ? `[attachment: ${path} (${a.contentType}, ${humanSize(a.size)})]`
                : `[attachment lost on the way: ${a.name}]`;
        });
        open.clear();
        return [content, ...lines].filter((l) => l !== "").join("\n");
    }

    function clear() {
        open.clear();
        if (dir) rmSync(dir, { recursive: true, force: true });
        dir = null;
    }

    return { piece, deliver, clear };
}
