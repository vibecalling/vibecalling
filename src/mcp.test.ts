import { expect, test } from "bun:test";
import { instructions, languageName } from "./mcp.ts";

test("the instructions follow the owner's language", () => {
    expect(languageName("it")).toBe("Italian");
    const de = instructions("Anna", true, "de");
    expect(de).toContain("German unless they speak another");
    expect(de).toContain("yes, I hear you");
    expect(instructions("Anna", true, "it")).toContain("sì, ti sento");
});
