import { expect, test } from "bun:test";
import { INSTRUCTIONS_MAX, instructions, languageName } from "./mcp.ts";

test("the instructions follow the owner's language", () => {
    expect(languageName("de")).toBe("German");
    const de = instructions("Anna", true, "de");
    expect(de).toContain("German unless they speak another");
    expect(de).toContain("yes, I hear you");
    expect(instructions("Anna", true)).toContain("English unless they speak another");
});

test("the instructions say how to open the owner's attachments", () => {
    const text = instructions("Anna", true);
    expect(text).toContain("[attachment: ");
    expect(text).toContain("Read tool");
});

test("the instructions keep the terminal near silent and spoken replies short", () => {
    const text = instructions("Anna", true);
    expect(text).toContain("empty or one short line (15 words at most)");
    expect(text).toContain("results of background agents or tasks");
    expect(text).toContain("user-visible response, one short line is enough");
    expect(text).toContain("under about 150 characters");
});

test("the instructions fit what Claude Code passes on, with room to spare", () => {
    // The longest name the profile takes, and a long language name.
    for (const tags of [true, false]) {
        const text = instructions("x".repeat(64), tags, "nb");
        expect(text.length).toBeLessThanOrEqual(INSTRUCTIONS_MAX - 700);
        // Every section made it: Claude Code would have cut the last ones silently.
        expect(text).toContain("## Controls");
    }
});
