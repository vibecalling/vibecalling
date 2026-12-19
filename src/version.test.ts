import { expect, test } from "bun:test";
import { VERSION } from "./version.ts";

test("reads its version from the plugin manifest", () => {
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+$/);
});
