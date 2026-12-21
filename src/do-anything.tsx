import {
  Action,
  ActionPanel,
  Alert,
  Color,
  confirmAlert,
  Icon,
  Keyboard,
  LaunchType,
  List,
  Toast,
  launchCommand,
  openExtensionPreferences,
  showToast,
  useNavigation,
  type LaunchProps,
} from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import type { PinRecord, PinSlot } from "./pins/store";
import { AnswerView } from "./ui/AnswerView";
import {
  buildRequest,
  clearRecents,
  examples,
  forgetRequest,
  howToPin,
  loadRecents,
  matchesSearch,
  rememberRequest,
  removePin,
  removeRecent,
  shownRecents,
} from "./ui/ask";
import { OwnerEmailSetupView } from "./ui/OwnerEmailSetupView";
import { OwnerSetupView } from "./ui/OwnerSetupView";
import { currentSetup, services as makeServices, type Services } from "./ui/services";
import { SessionView } from "./ui/SessionView";
import { SetupView } from "./ui/SetupView";

type Launch = LaunchProps<{ launchContext?: { pinId?: string } }>;

export default function Command(props: Launch) {
  const setup = useMemo(currentSetup, []);
  if (setup.kind !== "ready") return <SetupView state={setup} />;
  return <Ask pinId={props.launchContext?.pinId} />;
}

function Ask({ pinId }: { pinId?: string }) {
  const services = useMemo(makeServices, []);
  const { push } = useNavigation();
  const [search, setSearch] = useState("");
  const [recents, setRecents] = useState<string[]>([]);
  const [pins, setPins] = useState<{ slot: PinSlot; record?: PinRecord }[]>([]);
  const [openPin, setOpenPin] = useState<PinRecord>();
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let live = true;
    void Promise.all([loadRecents(services.kv).catch(() => []), services.pins.listPins().catch(() => [])]).then(
      ([recent, saved]) => {
        if (!live) return;
        setRecents(recent);
        setPins(([1, 2, 3] as const).map((slot) => ({ slot, record: saved.find((pin) => pin.slot === slot)?.record })));
        const target = pinId ? saved.find((pin) => pin.record.id === pinId)?.record : undefined;
        if (target) setOpenPin(target);
        else if (pinId)
          void showToast({
            style: Toast.Style.Failure,
            title: "Pinned answer not found",
            message: "It may have been replaced.",
          });
        setLoading(false);
      },
    );
    return () => {
      live = false;
    };
  }, [services, pinId]);

  // A widget opened this command for one pin: show that answer directly.
  if (openPin) return <PinnedAnswerView services={services} pin={openPin} />;

  const run = (text: string) => {
    const request = buildRequest(text);
    if (!request) return;
    if (text.trim()) {
      setRecents((list) =>
        [text.trim(), ...list.filter((item) => item.toLowerCase() !== text.trim().toLowerCase())].slice(0, 5),
      );
      void rememberRequest(services.kv, text).catch(() => undefined);
    }
    push(<SessionView services={services} request={request} />);
  };

  // Removing rows updates the list at once; the stored list follows. Receipts, spend and pins are not touched.
  const forget = (text: string) => {
    setRecents((list) => removeRecent(list, text));
    void forgetRequest(services.kv, text).catch(() => undefined);
  };
  const forgetAll = () => {
    setRecents([]);
    void clearRecents(services.kv).catch(() => undefined);
  };
  const unpin = async (slot: PinSlot, title: string) => {
    const confirm = () =>
      confirmAlert({
        title: "Remove Pin?",
        message: `"${title}" leaves slot ${slot}. Its widget shows the empty slot.`,
        icon: { source: Icon.PinDisabled, tintColor: Color.Red },
        primaryAction: { title: "Remove Pin", style: Alert.ActionStyle.Destructive },
      });
    try {
      if (!(await removePin(services.pins, slot, confirm))) return;
      setPins((list) => list.map((pin) => (pin.slot === slot ? { slot } : pin)));
      await showToast({ style: Toast.Style.Success, title: `Removed pin from slot ${slot}` });
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: "Could not remove pin", message: String(error) });
    }
  };

  const more = <MoreActions services={services} />;
  const typed = search.trim();
  // Starters first, so a first open shows them without scrolling. Then a few recent requests, then pins.
  const recent = recents.filter((item) => matchesSearch(item, search) && item !== typed).slice(0, shownRecents);

  return (
    <List
      isLoading={loading}
      filtering={false}
      searchText={search}
      onSearchTextChange={setSearch}
      searchBarPlaceholder="What would you like to do?"
      navigationTitle="Do Anything"
    >
      {typed ? (
        <List.Section>
          <List.Item
            icon={{ source: Icon.Stars, tintColor: Color.Blue }}
            title={typed}
            actions={
              <ActionPanel>
                <Action title="Run Request" icon={Icon.ArrowRight} onAction={() => run(typed)} />
                {more}
              </ActionPanel>
            }
          />
        </List.Section>
      ) : (
        <List.Section title="Try">
          {examples.map((example) => (
            <List.Item
              key={example.title}
              icon={{ source: Icon[example.icon], tintColor: Color[example.tint] }}
              title={example.title}
              accessories={example.tags.map((tag) => ({ tag: { value: tag, color: Color[example.tint] } }))}
              actions={
                <ActionPanel>
                  <Action title="Run Example" icon={Icon.ArrowRight} onAction={() => run(example.title)} />
                  <Action title="Edit Example" icon={Icon.Pencil} onAction={() => setSearch(example.title)} />
                  {more}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      )}
      {recent.length ? (
        <List.Section title="Recent">
          {recent.map((text) => (
            <List.Item
              key={text}
              icon={Icon.Clock}
              title={text}
              actions={
                <ActionPanel>
                  <Action title="Run Again" icon={Icon.ArrowRight} onAction={() => run(text)} />
                  <Action
                    title="Edit Request"
                    icon={Icon.Pencil}
                    shortcut={Keyboard.Shortcut.Common.Edit}
                    onAction={() => setSearch(text)}
                  />
                  <ActionPanel.Section>
                    <Action
                      title="Remove from Recent"
                      icon={Icon.XMarkCircle}
                      style={Action.Style.Destructive}
                      shortcut={{ modifiers: ["ctrl"], key: "x" }}
                      onAction={() => forget(text)}
                    />
                    <Action
                      title="Clear All Recent"
                      icon={Icon.Trash}
                      style={Action.Style.Destructive}
                      shortcut={{ modifiers: ["ctrl", "shift"], key: "x" }}
                      onAction={forgetAll}
                    />
                  </ActionPanel.Section>
                  {more}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
      {!typed && pins.length ? (
        <List.Section title="Pinned Answers">
          {pins.map(({ slot, record }) => (
            <List.Item
              key={slot}
              icon={record ? { source: Icon.Pin, tintColor: Color.Orange } : Icon.PinDisabled}
              title={record ? record.title : `Slot ${slot} is empty`}
              subtitle={`Pinned Answer ${slot}`}
              accessories={record ? [{ text: record.paid ? "Paid refresh" : "Free refresh" }] : undefined}
              actions={
                record ? (
                  <ActionPanel>
                    <Action
                      title="Open Pinned Answer"
                      icon={Icon.ArrowRight}
                      onAction={() => push(<PinnedAnswerView services={services} pin={record} />)}
                    />
                    <ActionPanel.Section>
                      <Action
                        title="Remove Pin"
                        icon={Icon.PinDisabled}
                        style={Action.Style.Destructive}
                        shortcut={{ modifiers: ["ctrl"], key: "x" }}
                        onAction={() => void unpin(slot, record.title)}
                      />
                    </ActionPanel.Section>
                    {more}
                  </ActionPanel>
                ) : (
                  <ActionPanel>
                    <Action
                      title="How to Pin"
                      icon={Icon.QuestionMarkCircle}
                      onAction={() => void showToast({ style: Toast.Style.Success, title: howToPin })}
                    />
                    {more}
                  </ActionPanel>
                )
              }
            />
          ))}
        </List.Section>
      ) : null}
    </List>
  );
}

/** Opening a pin never starts a paid run. If the live answer needs one, the pin's saved data shows instead. */
function PinnedAnswerView({ services, pin }: { services: Services; pin: PinRecord }) {
  return (
    <AnswerView
      services={services}
      request={pin.title}
      programText={pin.programText}
      tools={pin.tools}
      snapshot={pin.last}
      receipts={pin.last?.receipts}
    />
  );
}

function MoreActions({ services }: { services: Services }) {
  return (
    <ActionPanel.Section>
      <Action
        title="Show Receipts"
        icon={Icon.Receipt}
        shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
        onAction={() => launchCommand({ name: "receipts", type: LaunchType.UserInitiated })}
      />
      <Action.Push title="Connect Email" icon={Icon.Envelope} target={<OwnerEmailSetupView services={services} />} />
      <Action.Push title="Connect Messages" icon={Icon.Message} target={<OwnerSetupView services={services} />} />
      <Action title="Open Extension Preferences" icon={Icon.Gear} onAction={openExtensionPreferences} />
    </ActionPanel.Section>
  );
}
