import { describe, expect, test } from "bun:test";
import {
    claudeAncestor,
    loadsVibecallingChannel,
    parseWindowsProcess,
    parseWindowsProcessList,
    pipeMarkerPath,
    socketPath,
} from "./session.ts";

describe("loadsVibecallingChannel", () => {
    test("finds vibecalling after either channel flag", () => {
        expect(loadsVibecallingChannel("claude --channels plugin:vibecalling@vibecalling")).toBe(
            true,
        );
        expect(
            loadsVibecallingChannel(
                "claude --dangerously-load-development-channels plugin:vibecalling@vibecalling",
            ),
        ).toBe(true);
        expect(
            loadsVibecallingChannel("claude --channels=plugin:vibecalling@vibecalling --resume"),
        ).toBe(true);
    });

    test("finds vibecalling among several channels", () => {
        expect(
            loadsVibecallingChannel(
                "claude --channels plugin:telegram@claude-plugins-official plugin:vibecalling@vibecalling",
            ),
        ).toBe(true);
        expect(
            loadsVibecallingChannel(
                "claude --channels plugin:telegram@official,plugin:vibecalling@vibecalling",
            ),
        ).toBe(true);
        expect(
            loadsVibecallingChannel("claude --channels=plugin:a@b,plugin:vibecalling@vibecalling"),
        ).toBe(true);
    });

    test("is false without the flag", () => {
        expect(loadsVibecallingChannel("claude")).toBe(false);
        expect(loadsVibecallingChannel("claude --resume plugin:vibecalling@vibecalling")).toBe(
            false,
        );
        // the plugin's name before 0.5: that flag no longer loads this plugin
        expect(loadsVibecallingChannel("claude --channels=plugin:other@other")).toBe(false);
        expect(
            loadsVibecallingChannel(
                "claude --channels plugin:telegram@official --model opus plugin:vibecalling@vibecalling",
            ),
        ).toBe(false);
    });
});

describe("socketPath", () => {
    test("is a named pipe on Windows", () => {
        expect(socketPath("/x", 42, "win32")).toBe("\\\\.\\pipe\\vibecalling-42");
    });

    test("is a file under the state dir elsewhere", () => {
        expect(socketPath("/x", 42, "linux")).toBe("/x/s/42.sock");
        expect(socketPath("/x", 42, "darwin")).toBe("/x/s/42.sock");
    });
});

describe("parseWindowsProcess", () => {
    const sample = `
{
    "ParentProcessId":  4120,
    "Name":  "claude.exe",
    "CommandLine":  "\\"C:\\\\Users\\\\Gamer\\\\.local\\\\bin\\\\claude.exe\\" --channels plugin:vibecalling@vibecalling"
}
`;

    test("turns ConvertTo-Json output into ppid, comm and args", () => {
        expect(parseWindowsProcess(sample)).toEqual({
            ppid: 4120,
            comm: "claude.exe",
            args: '"C:\\Users\\Gamer\\.local\\bin\\claude.exe" --channels plugin:vibecalling@vibecalling',
        });
    });

    test("accepts a null command line", () => {
        expect(
            parseWindowsProcess('{"ParentProcessId":1,"Name":"System","CommandLine":null}'),
        ).toEqual({ ppid: 1, comm: "System", args: "" });
    });

    test("is null for empty or broken output", () => {
        expect(parseWindowsProcess("")).toBeNull();
        expect(parseWindowsProcess("not json")).toBeNull();
        expect(parseWindowsProcess('{"Name":"x"}')).toBeNull();
    });
});

describe("windows process list", () => {
    const sample =
        '[{"ProcessId":4,"ParentProcessId":0,"Name":"System"},{"ProcessId":4120,"ParentProcessId":900,"Name":"claude.exe"},{"ProcessId":5000,"ParentProcessId":4120,"Name":"bun.exe"},{"ProcessId":6000,"ParentProcessId":5000,"Name":"bun.exe"}]';

    test("parses an array and a single object", () => {
        expect(parseWindowsProcessList(sample)).toHaveLength(4);
        expect(parseWindowsProcessList('{"ProcessId":1,"ParentProcessId":0,"Name":"a"}')).toEqual([
            { pid: 1, ppid: 0, name: "a" },
        ]);
        expect(parseWindowsProcessList("garbage")).toEqual([]);
    });

    test("finds the claude ancestor in memory", () => {
        const procs = parseWindowsProcessList(sample);
        expect(claudeAncestor(procs, 6000)).toBe(4120);
        expect(claudeAncestor(procs, 4120)).toBeNull();
        expect(claudeAncestor(procs, 4)).toBeNull();
        expect(claudeAncestor(procs, 777)).toBeNull();
    });

    test("names the marker file", () => {
        expect(pipeMarkerPath("/x", 42)).toBe("/x/s/42.pipe");
    });
});
