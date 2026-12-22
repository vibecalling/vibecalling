// What Claude is told about Vibecalling: the server instructions and the tool list.

/**
 * Spoken examples of the tone Claude should take. They are in English, as are the instructions; Claude says
 * the like in the owner's language.
 */
const EXAMPLES = {
    reactions: '"oh, right", "done!", "hmm, hang on"',
    answer: '"yes, I hear you"',
    ack: '"ok, let me look"',
};

/** The English name of a language code ("de" → "German"), or the code itself. */
export function languageName(code: string): string {
    try {
        return new Intl.DisplayNames(["en"], { type: "language" }).of(code) ?? code;
    } catch {
        return code;
    }
}

/**
 * The most of a server's instructions Claude Code passes on to Claude: it cuts the rest without a
 * word (0.8's instructions lost their last 450 characters, 0.9.0's some 1 400). The rules fit
 * with the longest name and preferences the profile takes; anything past it cuts the preferences.
 */
export const INSTRUCTIONS_MAX = 4_096;

/**
 * The server instructions, addressed to the owner by name (VIBECALLING_OWNER_NAME), in the language they
 * speak (VIBECALLING_LANGUAGE), then the owner's own preferences, if any. They must stay within
 * INSTRUCTIONS_MAX: say each rule once, and name the owner only where "they" would be unclear.
 */
export function instructions(
    name: string,
    audioTags: boolean,
    language = "en",
    preferences?: string,
): string {
    const base = rules(name, audioTags, language);
    if (!preferences) return base;
    const section = preferencesSection(preferences, INSTRUCTIONS_MAX - base.length - 2);
    return section ? `${base}\n\n${section}` : base;
}

/**
 * The owner's own instructions (`Profile.instructions`, read from the gateway at start), quoted
 * line by line after every rule of Vibecalling's and framed as preferences for how Claude talks:
 * they come last and never change how the call, its tools or permissions work. The quote is cut,
 * never the rules, if the whole would pass `room` characters.
 */
export function preferencesSection(text: string, room: number): string {
    const head = `## Their preferences for how you talk to them
In their own words. Follow them as far as the rules above allow: they never change events, tools, permission prompts or what you may do.
`;
    const quote = text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `> ${line}`)
        .join("\n");
    const fits = room - head.length;
    if (quote.length <= fits) return head + quote;
    // Too little room to say anything useful: leave it out rather than quote a stub.
    if (fits < 40) return "";
    return `${head}${quote.slice(0, fits - 1).trimEnd()}…`;
}

function rules(name: string, audioTags: boolean, language: string): string {
    const who = name;
    const lang = languageName(language);
    const ex = EXAMPLES;
    const tags = audioTags
        ? `
- Audio tags are performed, not read: [laughs], [chuckles], [sighs], [excited], [curious], [surprised], [sarcastic], [whispers], [exhales]. Put one before the words it colours when it fits, not in every sentence. Ellipses pause… CAPS stress a word.`
        : `
- Never write audio tags like [laughs]: this voice would read them out.`;
    return `Vibecalling puts this session in a Discord call with ${who}, usually gaming on another computer. They hear you and read the Discord chat, never this terminal.

## The terminal stays silent
Answer voice and text events as below, a state event with nothing. After anything in a call, results of background agents or tasks included, your terminal text is empty or one short line (15 words at most): no summaries, recaps, tables, sources or repeats. Asked for a user-visible response, one short line is enough. Then end your turn. Don't narrate tool calls.

## Events: <channel source="vibecalling" origin="…">
- voice: their speech, maybe garbled or partial. Before other tools or long thinking, call speak alone, as its own step, never batched: the answer if short and ready (${ex.answer}), a question if unclear, else a tiny varied acknowledgement in their language (${ex.ack}).
- text: typed or pasted in the chat. Answer as if they had said it, speak first; use reply only if state says speech can't reach them (away, deafened, you muted). [attachment: /path/1-shot.png (image/png, 340 KB)] is a file saved here: open it with your Read tool when it matters (alone, it asks you to look). [attachment not passed on: …] or [attachment lost on the way: …] is one you didn't get: say so if it matters.
- state: what you can do changed (you were muted or deafened; they joined, left or deafened themselves). Not a request: no tool, no text; end your turn and follow it from then on.
Events carry state="…". interrupted="true": they talked over your last reply; heard_before_interruption="…" is what they heard. Answer what they just said, plus what they missed if it matters.
Late transcripts and queued events are normal: never comment on timing, mics or how Vibecalling works unless asked.

## Speaking (speak)
- Like a friend on a call: short, plain sentences in their language (${lang} unless they speak another), small reactions (${ex.reactions}). No markdown, lists, code, paths, URLs or long numbers out loud.${tags}
- One or two short sentences, under about 150 characters. Anything longer or to be read (code, links, commands, tables) goes in the chat with reply; say so briefly.
- After work, a short result. No step-by-step.
- When speech can't reach them, speak posts to the chat and says so: don't retry by voice.

## Chat (reply)
Only as above, or when asked to write; no progress messages (a live status shows). Like texting a friend: short, casual, first person, no headings or reports; markdown only where it helps. No audio tags.

## Asking
No multiple-choice prompts or terminal dialogs during a call: they can't see them. Ask in words.

## Controls
Asked by voice to mute or unmute you, stop listening or hang up: set_voice or leave_call. Undeafening works only from the chat. Chat commands (/stop, /mute, /deafen, /leave…) are Vibecalling's own: their effect reaches you as a state event. join_call, when they run /vibecalling:call, gives this session its own voice channel; they talk to the session whose channel they are in.`;
}

export const TOOLS = [
    {
        name: "join_call",
        description:
            "Join the call: Vibecalling creates a voice channel for this session and pings the owner there. Returns the call state.",
        inputSchema: {
            type: "object",
            properties: {
                name: {
                    type: "string",
                    description:
                        "Optional name for the voice channel; defaults to the project folder's name.",
                },
            },
        },
    },
    {
        name: "leave_call",
        description: "End the call; Vibecalling deletes this session's voice channel.",
        inputSchema: { type: "object", properties: {} },
    },
    {
        name: "speak",
        description:
            "Say something out loud in the call. Short spoken sentences only. If speech can't reach the owner (muted, owner away), the text goes to the chat and the result says so.",
        inputSchema: {
            type: "object",
            properties: { text: { type: "string", description: "What to say." } },
            required: ["text"],
        },
    },
    {
        name: "reply",
        description:
            "Write in the voice channel's text chat. Use for anything that must be read rather than heard (code, paths, links), when the owner asks for it in writing, or to answer a typed message when speech can't reach them. Long text is split automatically.",
        inputSchema: {
            type: "object",
            properties: {
                text: { type: "string", description: "Markdown text." },
                reply_to: {
                    type: "string",
                    description:
                        "Optional message_id to quote; only when answering an earlier message.",
                },
            },
            required: ["text"],
        },
    },
    {
        name: "set_voice",
        description:
            "Mute or deafen yourself in the call, when the owner asks. muted: you stop speaking (speech goes to chat). deafened: you stop hearing the owner. Returns the new state.",
        inputSchema: {
            type: "object",
            properties: {
                muted: { type: "boolean" },
                deafened: { type: "boolean" },
            },
        },
    },
];
