import { Action, ActionPanel, Color, Icon, List, openExtensionPreferences } from "@raycast/api";
import type { SetupState } from "./setup";

export const WALLET_URL = "https://app.monid.ai/wallet";

/** Copy for each setup problem. Kept apart from JSX so tests can read it. */
export function setupCopy(state: Exclude<SetupState, { kind: "ready" }>) {
  switch (state.kind) {
    case "missing-monid":
      return {
        title: "Add your Monid API key",
        description:
          "Do Anything runs real tools through Monid. Add your key in preferences, or choose Replay as the AI Provider to try recorded runs.",
      };
    case "missing-llm":
      return {
        title: `Set “${state.preference}” in preferences`,
        description:
          "Do Anything needs an AI provider to plan each request. Use Raycast AI, an Anthropic key, an OpenAI-compatible endpoint, or Replay.",
      };
    case "bad-cap":
      return { title: "Fix your daily spend limit", description: state.message };
  }
}

export function SetupView({ state }: { state: Exclude<SetupState, { kind: "ready" }> }) {
  const copy = setupCopy(state);
  return (
    <List>
      <List.EmptyView
        icon={{ source: Icon.Gear, tintColor: Color.SecondaryText }}
        title={copy.title}
        description={copy.description}
        actions={
          <ActionPanel>
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
          </ActionPanel>
        }
      />
    </List>
  );
}

export const walletEmptyCopy = {
  title: "Your Monid wallet is empty",
  description: "Add funds to run paid tools. Nothing was charged.",
};

export function WalletEmptyView() {
  return (
    <List>
      <List.EmptyView
        icon={{ source: Icon.Wallet, tintColor: Color.Orange }}
        title={walletEmptyCopy.title}
        description={walletEmptyCopy.description}
        actions={
          <ActionPanel>
            <Action.OpenInBrowser title="Open Monid Wallet" url={WALLET_URL} />
            <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
          </ActionPanel>
        }
      />
    </List>
  );
}
