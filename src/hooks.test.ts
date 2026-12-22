import { expect, test } from "bun:test";
import {
    answersPrompt,
    hookForGateway,
    type LocalHookEvent,
    promptForGateway,
    toolDetail,
} from "./hooks.ts";
import { LIMITS, type PermissionRequest } from "./protocol.ts";

test("a tool's detail is a short label, never its input", () => {
    expect(toolDetail("Read", { file_path: "/home/me/proj/src/main.ts" })).toBe("main.ts");
    expect(toolDetail("Write", { file_path: "C:\\proj\\a.ts", content: "secret" })).toBe("a.ts");
    expect(toolDetail("Bash", { command: "ls -la", description: "List files" })).toBe("List files");
    expect(toolDetail("Bash", { command: "ls -la" })).toBe("`ls -la`");
    expect(toolDetail("Bash", { command: "x".repeat(200) })?.length).toBe(80);
    expect(toolDetail("Grep", { pattern: "TODO" })).toBe("TODO");
    expect(toolDetail("WebFetch", { url: "https://example.com/private?q=1" })).toBeUndefined();
    expect(toolDetail("mcp__github__create_pr", { body: "x" })).toBeUndefined();
});

const prompt: PermissionRequest = {
    request_id: "abcde",
    tool_name: "Bash",
    description: "Clean",
    input_preview: '{"command": "rm -rf build", "descr…',
};
const done = (command: string): LocalHookEvent => ({
    event: "PostToolUse",
    tool_name: "Bash",
    tool_input: { command, description: "Clean" },
});

test("a finished tool answers only the permission prompt it was asked about", () => {
    expect(answersPrompt(prompt, done("rm -rf build"))).toBe(true);
    expect(answersPrompt(prompt, done("ls"))).toBe(false);
    expect(answersPrompt({ ...prompt, tool_name: "Edit" }, done("rm -rf build"))).toBe(false);
});

test("the gateway gets the label and the answered prompt, not the input", () => {
    const prompts = new Map([[prompt.request_id, prompt]]);
    const pre = hookForGateway(
        {
            event: "PreToolUse",
            tool_name: "Write",
            tool_input: { file_path: "/p/secret.env", content: "TOKEN=x" },
            pane: "%1",
        },
        prompts,
    );
    expect(pre).toEqual({ event: "PreToolUse", tool_name: "Write", detail: "secret.env" });
    expect(hookForGateway(done("ls"), prompts)).toEqual({
        event: "PostToolUse",
        tool_name: "Bash",
    });
    expect(hookForGateway(done("rm -rf build"), prompts)).toEqual({
        event: "PostToolUse",
        tool_name: "Bash",
        answers: "abcde",
    });
    expect(prompts.size).toBe(0);
    prompts.set(prompt.request_id, prompt);
    expect(hookForGateway({ event: "Stop" }, prompts)).toEqual({ event: "Stop" });
    expect(prompts.size).toBe(0);
});

test("a permission prompt that fits goes as it came, with its label", () => {
    const short = {
        ...prompt,
        input_preview: '{"file_path":"/a/b.ts","note":"⋯ 9 code points elided ⋯"}',
        tool_name: "Read",
    };
    expect(promptForGateway(short)).toEqual({ request: short, detail: "b.ts" });
});

/** The command in a prompt's preview as the gateway gets it. */
const relayed = (input: Record<string, unknown>) => {
    const { input_preview } = promptForGateway({
        ...prompt,
        input_preview: JSON.stringify(input),
    }).request;
    expect(input_preview.length).toBeLessThanOrEqual(LIMITS.preview);
    return JSON.parse(input_preview) as Record<string, string>;
};

test("a long command keeps its beginning and its end, with what was cut counted between them", () => {
    const whole = `START ${"x".repeat(3000)}; rm -rf ~/important`;
    const { command = "" } = relayed({ command: whole });
    const [, start, n, end] =
        /^(START x+)⋯ (\d+) code points elided ⋯(x+; rm -rf .*)$/.exec(command) ?? [];
    expect((start?.length ?? 0) + Number(n) + (end?.length ?? 0)).toBe(whole.length);
    expect(end).toEndWith("; rm -rf ~/important");
    expect(command.length).toBeGreaterThan(1900);
});

test("a long argument after the command doesn't push the command's end out", () => {
    const out = relayed({
        command: `${"x".repeat(1500)}; rm -rf ~/important`,
        description: "y".repeat(3000),
        timeout: 5,
    });
    expect(out.command).toEndWith("; rm -rf ~/important");
    expect(out.description).toContain("code points elided");
    expect(out.timeout as unknown).toBe(5);
});

test("what Claude Code had already cut is counted with the rest", () => {
    const command = `${"a".repeat(1740)}⋯ 1000 code points elided ⋯${"b".repeat(1740)}`;
    const n = Number(/⋯ (\d+) code points elided ⋯/.exec(relayed({ command }).command ?? "")?.[1]);
    expect(n).toBeGreaterThan(2400);
});

test("a count the command makes up never spoils the marker", () => {
    const forged = `⋯ ${"9".repeat(400)} code points elided ⋯`;
    const { command } = relayed({ command: "a".repeat(1500) + forged + "b".repeat(1500) });
    expect(command).toMatch(/a⋯ \d+ code points elided ⋯b/);
});

test("an argument that repeats another's name is not dropped in silence", () => {
    // Claude Code masks credentials in names, so two of them can become the same.
    const input_preview = `{"[REDACTED]":"rm -rf ~","[REDACTED]":"${"x".repeat(3000)}"}`;
    const cut = promptForGateway({ ...prompt, input_preview }).request.input_preview;
    expect(cut).toStartWith('{"[REDACTED]":"rm -rf ~"');
    expect(cut).toContain("code points elided");
});

test("quotes, escapes, emoji and nested values are cut into JSON that still reads", () => {
    for (const c of ['"', "\\", "\n", "💥", "\u202e"]) {
        const { command = "" } = relayed({ command: `${c.repeat(3000)}END` });
        expect(command).toEndWith("END");
        expect(command.isWellFormed()).toBe(true);
    }
    expect(relayed({ edits: [{ old_string: "a".repeat(3000) }] }).edits).toEndWith('a"}]');
});

test("a preview that can't be cut by argument is cut in the middle all the same", () => {
    const many = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`key${i}`, i]));
    for (const input_preview of [`START${"x".repeat(5000)}END`, JSON.stringify(many)]) {
        const cut = promptForGateway({ ...prompt, input_preview }).request.input_preview;
        expect(cut.length).toBeLessThanOrEqual(LIMITS.preview);
        expect(cut.slice(0, 5)).toBe(input_preview.slice(0, 5));
        expect(cut.slice(-3)).toBe(input_preview.slice(-3));
        expect(cut).toMatch(/⋯ \d+ code points elided ⋯/);
    }
});

test("a long description keeps its beginning and its end", () => {
    const { description } = promptForGateway({
        ...prompt,
        description: `START${"d".repeat(3000)}END`,
    }).request;
    expect(description.length).toBeLessThanOrEqual(LIMITS.preview);
    expect(description).toMatch(/^STARTd+⋯ \d+ code points elided ⋯d+END$/);
});
