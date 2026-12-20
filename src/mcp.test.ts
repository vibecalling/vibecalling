import { expect, test } from "bun:test";
import { instructions, languageName } from "./mcp.ts";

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
