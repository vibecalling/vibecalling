import { expect, test } from "bun:test";
import { loadProfile, loadRemote, parseEnv } from "./config.ts";

test("parses KEY=VALUE lines, quotes and comments", () => {
    expect(parseEnv('# c\nA=1\nB = "two"\n\nbad line\nC=\n')).toEqual({ A: "1", B: "two", C: "" });
});

test("the environment wins over the file", () => {
    expect(
        loadRemote(
            { VIBECALLING_TOKEN: "env" },
            { VIBECALLING_GATEWAY_URL: "wss://gw/link", VIBECALLING_TOKEN: "file" },
        ),
    ).toEqual({ gatewayUrl: "wss://gw/link", token: "env" });
});

test("the link needs both the gateway url and the token", () => {
    expect(
        loadRemote(
            { VIBECALLING_GATEWAY_URL: "wss://gw.vibecalling.app/link", VIBECALLING_TOKEN: "bs_x" },
            {},
        ),
    ).toEqual({ gatewayUrl: "wss://gw.vibecalling.app/link", token: "bs_x" });
    expect(() =>
        loadRemote({ VIBECALLING_GATEWAY_URL: "wss://gw.vibecalling.app/link" }, {}),
    ).toThrow(/VIBECALLING_TOKEN/);
    expect(() => loadRemote({ VIBECALLING_TOKEN: "bs_x" }, {})).toThrow(/VIBECALLING_GATEWAY_URL/);
    expect(loadRemote({}, {})).toBeNull();
});

test("reads the optional owner name and language", () => {
    expect(
        loadProfile({ VIBECALLING_OWNER_NAME: " Fran ", VIBECALLING_LANGUAGE: "en" }, {}),
    ).toEqual({
        ownerName: "Fran",
        language: "en",
    });
    expect(loadProfile({ VIBECALLING_LANGUAGE: "de" }, {})).toEqual({ language: "de" });
});

test("without VIBECALLING_LANGUAGE the profile speaks English, Vibecalling's default", () => {
    expect(loadProfile({}, {})).toEqual({ language: "en" });
});

test("the installers' double-quoted name reads back exactly", () => {
    const name = `O'Neil "the $HOME" \`id\` x`;
    expect(loadProfile({}, parseEnv(`VIBECALLING_OWNER_NAME="${name}"\n`)).ownerName).toBe(name);
});
