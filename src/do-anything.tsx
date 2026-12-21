import {
  Action,
  ActionPanel,
  Clipboard,
  Color,
  Detail,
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
  cleanSelection,
  examples,
  howToPin,
  launchSelection,
  loadRecents,
  matchesSearch,
  plainTextBlock,
  rememberRequest,
  selectionLabel,
  selectionSuggestion,
  type SelectionContext,
} from "./ui/ask";
import { OwnerEmailSetupView } from "./ui/OwnerEmailSetupView";
import { OwnerSetupView } from "./ui/OwnerSetupView";
import { currentSetup, services as makeServices, type Services } from "./ui/services";
import { SessionView } from "./ui/SessionView";
import { SetupView } from "./ui/SetupView";

type Launch = LaunchProps<{ launchContext?: { pinId?: string } & SelectionContext }>;

/**
 * Opening this view never reads the selection: in an open view, getSelectedText() can copy through the
 * front app and hide the Raycast window. "Ask About Selection" reads it first and passes it in launchContext.
 */
export default function Command(props: Launch) {
  const setup = useMemo(currentSetup, []);
  const launched = useMemo(() => launchSelection(props.launchContext), [props.launchContext]);
  if (setup.kind !== "ready") return <SetupView state={setup} />;
  return <Ask pinId={props.launchContext?.pinId} launched={launched} />;
}

function Ask({ pinId, launched }: { pinId?: string; launched: ReturnType<typeof launchSelection> }) {
  const services = useMemo(makeServices, []);
  const { push } = useNavigation();
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<string | undefined>(launched.selection);
  const [useSelection, setUseSelection] = useState(true);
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

  useEffect(() => {
    if (launched.noSelection) void showToast({ style: Toast.Style.Failure, title: "No text selected" });
  }, [launched]);

  // The clipboard can be read without moving focus, so this is safe inside the open view.
  const useClipboard = async () => {
    const text = cleanSelection(await Clipboard.readText().catch(() => undefined));
    if (!text) return void showToast({ style: Toast.Style.Failure, title: "Clipboard has no text" });
    setSelection(text);
    setUseSelection(true);
  };

  // A widget opened this command for one pin: show that answer directly.
  if (openPin) return <PinnedAnswerView services={services} pin={openPin} />;

  const run = (text: string, withSelection = useSelection) => {
    const request = buildRequest(text, selection, withSelection);
    if (!request) return;
    if (text.trim()) {
      setRecents((list) =>
        [text.trim(), ...list.filter((item) => item.toLowerCase() !== text.trim().toLowerCase())].slice(0, 5),
      );
      void rememberRequest(services.kv, text).catch(() => undefined);
    }
    push(<SessionView services={services} request={request} />);
  };

  const more = <MoreActions services={services} />;
  const toggle = selection ? (
    <Action
      title={useSelection ? "Stop Using Selection" : "Use Selection"}
      icon={useSelection ? Icon.Circle : Icon.CheckCircle}
      shortcut={{ modifiers: ["cmd"], key: "t" }}
      onAction={() => setUseSelection((value) => !value)}
    />
  ) : null;
  const typed = search.trim();
  const shownRecents = recents.filter((item) => matchesSearch(item, search) && item !== typed);
  const filled = pins.filter((pin) => pin.record);
  const firstRun = !loading && !recents.length && !filled.length && !typed;
  const suggestion = typed ? undefined : selectionSuggestion(selection);

  return (
    <List
      isLoading={loading}
      filtering={false}
      searchText={search}
      onSearchTextChange={setSearch}
      searchBarPlaceholder="What would you like to do?"
      navigationTitle="Do Anything"
    >
      <List.Section>
        {suggestion ? (
          <List.Item
            icon={{ source: Icon.Building, tintColor: Color.Purple }}
            title={suggestion}
            accessories={[{ text: "Funding · Profile · News" }]}
            actions={
              <ActionPanel>
                <Action title="Run Request" icon={Icon.ArrowRight} onAction={() => run(suggestion, false)} />
                <Action title="Edit Request" icon={Icon.Pencil} onAction={() => setSearch(suggestion)} />
                {more}
              </ActionPanel>
            }
          />
        ) : null}
        {typed ? (
          <List.Item
            icon={{ source: Icon.Stars, tintColor: Color.Blue }}
            title={typed}
            subtitle={selection && useSelection ? "With selected text" : undefined}
            actions={
              <ActionPanel>
                <Action title="Run Request" icon={Icon.ArrowRight} onAction={() => run(typed)} />
                {toggle}
                {more}
              </ActionPanel>
            }
          />
        ) : null}
        {selection ? (
          <List.Item
            icon={useSelection ? { source: Icon.CheckCircle, tintColor: Color.Green } : Icon.Circle}
            title={selectionLabel(selection)}
            subtitle={useSelection ? undefined : "Off"}
            actions={
              <ActionPanel>
                {typed ? (
                  <Action title="Run Request" icon={Icon.ArrowRight} onAction={() => run(typed)} />
                ) : (
                  <Action title="Ask About Selection" icon={Icon.ArrowRight} onAction={() => run("", true)} />
                )}
                {toggle}
                <Action.Push title="Show Selection" icon={Icon.Eye} target={<SelectionView text={selection} />} />
                {more}
              </ActionPanel>
            }
          />
        ) : typed ? null : (
          <List.Item
            icon={Icon.Text}
            title="Ask About Selected Text"
            subtitle="Select text in any app, then run Ask About Selection"
            actions={
              <ActionPanel>
                <Action title="Use Clipboard Text" icon={Icon.Clipboard} onAction={useClipboard} />
                {more}
              </ActionPanel>
            }
          />
        )}
      </List.Section>
      {firstRun ? (
        <List.Section title="Try">
          {examples.map((example) => (
            <List.Item
              key={example.title}
              icon={{ source: Icon[example.icon], tintColor: Color[example.tint] }}
              title={example.title}
              accessories={[{ text: example.tool }]}
              actions={
                <ActionPanel>
                  <Action title="Run Example" icon={Icon.ArrowRight} onAction={() => run(example.title, false)} />
                  <Action title="Edit Example" icon={Icon.Pencil} onAction={() => setSearch(example.title)} />
                  {more}
                </ActionPanel>
              }
            />
          ))}
        </List.Section>
      ) : null}
      {shownRecents.length ? (
        <List.Section title="Recent">
          {shownRecents.map((text) => (
            <List.Item
              key={text}
              icon={Icon.Clock}
              title={text}
              actions={
                <ActionPanel>
                  <Action title="Run Again" icon={Icon.ArrowRight} onAction={() => run(text, false)} />
                  <Action
                    title="Edit Request"
                    icon={Icon.Pencil}
                    shortcut={Keyboard.Shortcut.Common.Edit}
                    onAction={() => setSearch(text)}
                  />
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

/** The full selected text, shown as plain text in a code block so nothing in it renders as Markdown. */
function SelectionView({ text }: { text: string }) {
  return (
    <Detail
      navigationTitle="Selected Text"
      markdown={plainTextBlock(text)}
      actions={
        <ActionPanel>
          <Action.CopyToClipboard title="Copy Selection" content={text} />
        </ActionPanel>
      }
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
