import type { ConfirmRun } from "./session";

/**
 * Script bodies by the first run's idempotency key. The agent reports a script's text through `onScript`
 * just before its Confirm event, which carries only the runs. "Show Script" reads it back here.
 */
const bodies = new Map<string, string>();
const limit = 20;

export function rememberScript(body: string, runs: readonly Pick<ConfirmRun, "idempotencyKey">[]) {
  const key = runs[0]?.idempotencyKey;
  if (!key) return;
  bodies.delete(key);
  bodies.set(key, body);
  while (bodies.size > limit) bodies.delete(bodies.keys().next().value!);
}

export function scriptBody(runs: readonly Pick<ConfirmRun, "idempotencyKey">[]): string | undefined {
  const key = runs[0]?.idempotencyKey;
  return key ? bodies.get(key) : undefined;
}

/** The script in a code fence longer than any backtick run inside it, so the text can never close it early. */
export function scriptFence(body: string) {
  const longest = Math.max(0, ...(body.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}js\n${body}\n${fence}`;
}
