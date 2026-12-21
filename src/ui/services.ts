// Wiring for the command screens. Screens import from here, never build clients themselves.
import { AI, environment, getPreferenceValues } from "@raycast/api";
import type { QueryResult, QueryRunner } from "../core/contracts";
import { pickProvider } from "../agent/llm";
import type { AgentDeps } from "../agent/types";
import { Ledger } from "../core/ledger";
import { MonidClient, createQueryRunner } from "../core/monid";
import { getMonidApiKey, raycastKV } from "../core/storage/raycast";
import { PinStore } from "../pins/store";
import type { Approval } from "./confirm";
import { normalizePreferences, setupState, type Preferences, type SetupState } from "./setup";
import { rememberScript } from "./script";

export function preferences() {
  return normalizePreferences(getPreferenceValues<Preferences>());
}

export function currentSetup(): SetupState {
  return setupState(preferences(), getMonidApiKey(), environment.canAccess(AI));
}

export function services() {
  const prefs = preferences();
  const kv = raycastKV;
  const client = new MonidClient({ apiKey: getMonidApiKey() });
  const setup = currentSetup();
  const dailyCapMicros = setup.kind === "ready" ? setup.dailyCapMicros : 0;
  const canUseAI = environment.canAccess(AI);
  /** A runner bound to one approval. Without one, paid queries return saved data or ask for a Confirm. */
  const runner = (confirmation?: Approval): QueryRunner =>
    createQueryRunner({
      client,
      kv,
      dailyCapMicros,
      ownerEmail: prefs.ownerEmail,
      ownerPhone: prefs.ownerPhone,
      confirmation,
    });
  return {
    prefs,
    kv,
    client,
    dailyCapMicros,
    // With the client, opening Receipts rechecks runs that were still pending at the client timeout.
    ledger: new Ledger(kv, client),
    pins: new PinStore(kv),
    owner: { ownerEmail: prefs.ownerEmail?.trim() || undefined, ownerPhone: prefs.ownerPhone?.trim() || undefined },
    /** Run one approved query through the core runner, which enforces price, owner and spend rules. */
    execute(approval: Approval, signal: AbortSignal): Promise<QueryResult> {
      return runner(approval)(approval.query, { mode: "interactive", signal });
    },
    runner,
    /** Everything the agent needs. The agent never sees the Monid key or spends without a Confirm. */
    agentDeps(): AgentDeps {
      return {
        llm: pickProvider(prefs, canUseAI),
        // The real client: Unit 1's owner setup helpers need more than discover and inspect.
        monid: client,
        makeQueryRunner: (confirmation) => runner(confirmation),
        kv,
        preferences: prefs,
        now: Date.now,
        // The script text is not in the Confirm event. Keep it so Confirm can show it one key away.
        onScript: (body, runs) => rememberScript(body, runs),
      };
    },
  };
}
export type Services = ReturnType<typeof services>;
