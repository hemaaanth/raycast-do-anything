import { Action, Clipboard, Form, ActionPanel, Icon, Keyboard, open, showHUD, useNavigation } from "@raycast/api";
import { useEffect, useMemo, useState } from "react";
import type { QueryResult, QueryRunner, Receipt, ToolDescriptor } from "../core/contracts";
import { screenHistory } from "../agent";
import type { Message } from "../agent/types";
import { evaluate, type EvaluatedProgram } from "../openui";
import { OpenUIScreen } from "../render";
import { answerMarkdown, followUpHistory, routeIntent, withoutProgramPin } from "./answer";
import type { PinRecord } from "../pins/store";
import { PinForm } from "./PinForm";
import { PinSnapshotView } from "./PinSnapshotView";
import { uniqueReceipts } from "./receipts";
import { RequestReceipts } from "./ReceiptView";
import { RunToolScreen } from "./RunToolScreen";
import type { Services } from "./services";
import { SessionView } from "./SessionView";

export interface AnswerProps {
  services: Services;
  request: string;
  programText: string;
  tools: ToolDescriptor[];
  seed?: Record<string, QueryResult>;
  /** A pin's saved widget data. Shown when the live answer cannot load without a new paid run. */
  snapshot?: PinRecord["last"];
  history?: Message[];
  receipts?: Receipt[];
  /** The approved runs, so each receipt shows the title and icon it had on Confirm. */
  runs?: Parameters<typeof RequestReceipts>[0]["runs"];
}

const empty: EvaluatedProgram = {
  root: null,
  queries: [],
  dataSources: [],
  isLoading: true,
  replay: false,
  warnings: [],
};

/** The rendered answer. Queries without a saved result run free or return the last saved data; nothing paid runs here. */
export function AnswerView(props: AnswerProps) {
  const { services, programText, tools, seed } = props;
  const { push } = useNavigation();
  const [program, setProgram] = useState<EvaluatedProgram>(empty);
  const [error, setError] = useState<string>();

  const runner: QueryRunner = useMemo(() => services.runner(), [services]);

  useEffect(() => {
    const abort = new AbortController();
    evaluate(programText, {
      mode: "interactive",
      signal: abort.signal,
      queryRunner: runner,
      tools,
      seed,
    })
      .then((next) => {
        if (abort.signal.aborted) return;
        setProgram(next);
        setError(undefined);
      })
      .catch((reason: Error) => {
        if (abort.signal.aborted) return;
        setError(reason.message);
      });
    return () => abort.abort();
  }, [programText]);

  const title = String(program.root?.props.title ?? "") || props.request;
  // Every run of this request, once each.
  const receipts = uniqueReceipts([
    ...(props.receipts ?? []),
    ...program.dataSources.flatMap(({ receipt }) => (receipt ? [receipt] : [])),
  ]);
  // The follow-up sees the data on this screen, not only the program source.
  const history = [...followUpHistory(props.history, props.request, programText), ...screenHistory(seed)];
  const followUp = (text: string) => push(<SessionView services={services} request={{ request: text, history }} />);
  const pin = () =>
    push(<PinForm services={services} title={title} programText={programText} tools={tools} program={program} />);

  const onIntent = (intent: Parameters<typeof routeIntent>[0]) =>
    routeIntent(intent, {
      openUrl: (url) => void open(url),
      copy: (text) => void Clipboard.copy(text).then(() => showHUD("Copied")),
      followUp,
      pin,
      runTool: (run) =>
        push(<RunToolScreen services={services} provider={run.provider} endpoint={run.endpoint} input={run.input} />),
    });

  const ready = !error && !!program.root;
  const appActions = (
    <>
      {ready && (
        <Action title="Pin to Root Search" icon={Icon.Pin} shortcut={Keyboard.Shortcut.Common.Pin} onAction={pin} />
      )}
      {
        <Action.Push
          title="Ask Follow-Up"
          icon={Icon.Bubble}
          shortcut={{ modifiers: ["cmd"], key: "f" }}
          target={<FollowUpForm onSubmit={followUp} />}
        />
      }
      {receipts.length ? (
        <Action.Push
          title={receipts.length > 1 ? "Show Receipts" : "Show Receipt"}
          icon={Icon.Receipt}
          shortcut={{ modifiers: ["cmd", "shift"], key: "r" }}
          target={<RequestReceipts receipts={receipts} runs={props.runs} />}
        />
      ) : null}
      {ready && (
        <Action.CopyToClipboard
          title="Copy as Markdown"
          icon={Icon.Document}
          shortcut={{ modifiers: ["cmd", "shift"], key: "m" }}
          content={answerMarkdown(program.root)}
        />
      )}
    </>
  );

  // The app's own Pin action carries the Pin shortcut, so the program's Pin() is not shown again.
  const screen = useMemo(() => withoutProgramPin(program), [program]);

  if (error && props.snapshot) return <PinSnapshotView title={title} last={props.snapshot} reason={error} />;

  return (
    <OpenUIScreen
      program={screen}
      onIntent={onIntent}
      isLoading={program.isLoading}
      error={error}
      appActions={appActions}
    />
  );
}

/** A short form for the next question. The answer so far goes along as history. */
export function FollowUpForm({ onSubmit }: { onSubmit: (text: string) => void }) {
  const [error, setError] = useState<string>();
  return (
    <Form
      navigationTitle="Ask Follow-Up"
      actions={
        <ActionPanel>
          <Action.SubmitForm
            title="Ask"
            icon={Icon.ArrowRight}
            onSubmit={({ text }: { text: string }) => {
              if (!text.trim()) return setError("Type a question.");
              onSubmit(text.trim());
            }}
          />
        </ActionPanel>
      }
    >
      <Form.TextArea
        id="text"
        title="Follow-Up"
        placeholder="What next?"
        error={error}
        onChange={() => setError(undefined)}
      />
    </Form>
  );
}
