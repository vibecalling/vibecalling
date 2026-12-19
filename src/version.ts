// Vibecalling's own version, read from the plugin manifest, so the MCP server always reports the
// code it actually runs.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const VERSION: string = (
    JSON.parse(readFileSync(join(ROOT, ".claude-plugin", "plugin.json"), "utf8")) as {
        version: string;
    }
).version;
