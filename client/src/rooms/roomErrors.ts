export const SESSION_EXPIRED = "Your session has expired. Sign out and sign in again.";
export const OTHER_TAB = "The game is open in another tab. Carry on there, or reload this page.";
const OUT_OF_REACH = "The game’s server can’t be reached. Please try again.";

/** What the server and the connection to it say when something goes wrong, and our words for it. */
const ROOM_ERRORS: Record<string, string> = {
    "Authentication required": SESSION_EXPIRED,
    "Invalid or expired session": SESSION_EXPIRED,
    "xhr poll error": OUT_OF_REACH,
    "websocket error": OUT_OF_REACH,
    timeout: OUT_OF_REACH,
    "Could not connect to the game server.": OUT_OF_REACH,
    "Server request timed out. Please try again.": OUT_OF_REACH,
    "Stale connection": OTHER_TAB,
    "You are already in an active room": "You’re already in a room. Reload this page to go back to it.",
    "You are already in another room": "You’re already in a room. Reload this page to go back to it.",
};

/** Says what went wrong. `own` has the words for one page, and anything unknown gets the fallback. */
export function describeRoomError(
    err: unknown,
    own: Record<string, string>,
    fallback: string
): string {
    const message = err instanceof Error ? err.message : "";
    return own[message] ?? ROOM_ERRORS[message] ?? fallback;
}
