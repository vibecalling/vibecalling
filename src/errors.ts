// Errors shown to Claude as a tool result rather than logged as a failure.

/** Something the call can't do right now (not in a call, the gateway refused the link...). */
export class CallError extends Error {
    override name = "CallError";
}
