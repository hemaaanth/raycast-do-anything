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
import { setupState, type Preferences, type SetupState } from "./setup";

export function preferences() {
  return getPreferenceValues<Preferences>();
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
    ledger: new Ledger(kv),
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
        monid: {
          discover: (q, options) => client.discover(q, options),
          inspect: (provider, endpoint, options) => client.inspect(provider, endpoint, options),
        },
        makeQueryRunner: (confirmation) => runner(confirmation),
        kv,
        preferences: prefs,
        now: Date.now,
      };
    },
  };
}
export type Services = ReturnType<typeof services>;
