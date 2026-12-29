export const STOP_GRACE_SECONDS = 120;
// Allow time for client flushes and VM shutdown before abandoning the wait.
export const QUIT_TIMEOUT_MS = (STOP_GRACE_SECONDS * 2 + 30) * 1000;
