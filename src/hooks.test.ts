import { expect, test } from "bun:test";
import {
    answersPrompt,
    hookForGateway,
    type LocalHookEvent,
    promptForGateway,
    toolDetail,
} from "./hooks.ts";
import type { PermissionRequest } from "./protocol.ts";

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

test("a permission prompt goes with its label, cut to what the gateway takes", () => {
    const long = { ...prompt, input_preview: `{"file_path": "/a/b.ts", "x": "${"y".repeat(3000)}` };
    const out = promptForGateway({ ...long, tool_name: "Edit" });
    expect(out.request.input_preview).toHaveLength(2000);
    expect(out.detail).toBeUndefined(); // cut short: no JSON to read the file from
    expect(
        promptForGateway({ ...prompt, input_preview: '{"file_path":"/a/b.ts"}', tool_name: "Read" })
            .detail,
    ).toBe("b.ts");
});
