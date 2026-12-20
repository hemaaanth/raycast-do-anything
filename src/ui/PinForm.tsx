import {
  Action,
  ActionPanel,
  Alert,
  Form,
  Icon,
  PopToRootType,
  Toast,
  confirmAlert,
  showHUD,
  showToast,
  useNavigation,
} from "@raycast/api";
import { randomUUID } from "node:crypto";
import { useEffect, useState } from "react";
import type { ToolDescriptor } from "../core/contracts";
import { formatMicros, parseUsd } from "../core/ledger";
import type { EvaluatedProgram } from "../openui";
import { planPin } from "../pins/program";
import { pinSlots, type PinRecord, type PinSlot } from "../pins/store";
import { toWidgetSpec } from "../render/spec";
import {
  dailyMaxMicros,
  firstEmptySlot,
  pinMath,
  pinPrice,
  refreshChoices,
  widgetSummary,
  type PinPrice,
} from "./pinPlan";
import type { Services } from "./services";
import { truncate } from "./wording";

interface Props {
  services: Services;
  title: string;
  programText: string;
  tools: ToolDescriptor[];
  program: EvaluatedProgram;
}

interface Values {
  slot: string;
  interval: string;
  dailyCap?: string;
  approve?: boolean;
}

const usd = (micros: number) => formatMicros(micros).slice(1);

/** Choose a slot and refresh interval. A paid pin shows its daily math and needs explicit approval. */
export function PinForm({ services, title, programText, tools, program }: Props) {
  const { pop } = useNavigation();
  const [slots, setSlots] = useState<Partial<Record<PinSlot, string>>>();
  const [slot, setSlot] = useState<string>();
  const [price, setPrice] = useState<PinPrice>();
  const [interval, setRefresh] = useState<string>(String(refreshChoices[0].seconds));
  const [capError, setCapError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const draft = (): PinRecord => ({
    id: randomUUID(),
    title: truncate(title, 60),
    programText,
    tools,
    createdAt: Date.now(),
    intervalSeconds: Number(interval),
    paid: null,
  });

  useEffect(() => {
    services.pins
      .listPins()
      .then((pins) => {
        const filled = Object.fromEntries(pins.map(({ slot, record }) => [slot, record.title]));
        setSlots(filled);
        setSlot(String(firstEmptySlot(filled)));
      })
      .catch(() => {
        setSlots({});
        setSlot("1");
      });
    planPin(draft())
      .then(({ queries }) => setPrice(pinPrice(queries, tools)))
      .catch((error: Error) => setPrice({ kind: "refused", reason: error.message }));
  }, []);

  const seconds = Number(interval);
  const paid = price?.kind === "paid" ? price : undefined;
  const dayMax = paid ? dailyMaxMicros(paid.perRefreshMicros, seconds) : 0;

  async function save(values: Values) {
    if (saving || !price || price.kind === "refused") return;
    let paidApproval: PinRecord["paid"] = null;
    if (paid) {
      let cap: number;
      try {
        cap = parseUsd(values.dailyCap);
      } catch (error) {
        setCapError((error as Error).message);
        return;
      }
      if (cap < paid.perRefreshMicros) {
        setCapError(`Set at least ${formatMicros(paid.perRefreshMicros)} so one refresh can run.`);
        return;
      }
      if (!values.approve) {
        await showToast({ style: Toast.Style.Failure, title: "Approve the daily limit to pin a paid answer" });
        return;
      }
      paidApproval = { perRefreshMaxMicros: paid.perRefreshMicros, dailyCapMicros: cap, approvedAt: Date.now() };
    }
    const target = Number(values.slot) as PinSlot;
    const replaced = slots?.[target];
    if (
      replaced &&
      !(await confirmAlert({
        title: `Replace Pinned Answer ${target}?`,
        message: `“${replaced}” will be removed from Pinned Answer ${target}.`,
        primaryAction: { title: "Replace", style: Alert.ActionStyle.Destructive },
      }))
    )
      return;
    const record: PinRecord = { ...draft(), paid: paidApproval };
    if (program.root) {
      const fetched = program.dataSources.map((source) => source.fetchedAt);
      record.last = {
        spec: toWidgetSpec(program),
        fetchedAt: Math.round(Math.min(Date.now(), ...fetched)),
        receipts: program.dataSources.flatMap(({ receipt }) => (receipt ? [receipt] : [])),
      };
    }
    setSaving(true);
    try {
      await services.pins.savePin(target, record);
      await showHUD(`Pinned. Add 'Pinned Answer ${target}' in Manage Widgets.`, {
        popToRootType: PopToRootType.Immediate,
      });
    } catch (error) {
      setSaving(false);
      await showToast({ style: Toast.Style.Failure, title: "Could not pin", message: (error as Error).message });
    }
  }

  if (price?.kind === "refused")
    return (
      <Form
        navigationTitle="Pin to Root Search"
        actions={
          <ActionPanel>
            <Action title="Back to Answer" icon={Icon.ArrowLeft} onAction={pop} />
          </ActionPanel>
        }
      >
        <Form.Description title="Cannot Pin" text={price.reason} />
      </Form>
    );

  return (
    <Form
      navigationTitle="Pin to Root Search"
      isLoading={!slots || !price || saving}
      actions={
        <ActionPanel>
          {price && slots && (
            <Action.SubmitForm
              title={paid ? `Pin (up to ${formatMicros(dayMax)} a Day)` : "Pin Answer"}
              icon={Icon.Pin}
              onSubmit={save}
            />
          )}
        </ActionPanel>
      }
    >
      <Form.Description title="Answer" text={title} />
      {program.root && <Form.Description title="Widget" text={widgetSummary(toWidgetSpec(program))} />}
      <Form.Dropdown id="slot" title="Slot" value={slot ?? "1"} onChange={setSlot}>
        {pinSlots.map((n) => (
          <Form.Dropdown.Item
            key={n}
            value={String(n)}
            title={`Pinned Answer ${n} — ${slots?.[n] ? "replaces " + truncate(slots[n], 40) : "empty"}`}
          />
        ))}
      </Form.Dropdown>
      <Form.Dropdown id="interval" title="Refresh" value={interval} onChange={setRefresh}>
        {refreshChoices.map((choice) => (
          <Form.Dropdown.Item key={choice.seconds} value={String(choice.seconds)} title={choice.title} />
        ))}
      </Form.Dropdown>
      {price?.kind === "free" && <Form.Description title="Price" text="Free. Refreshes never spend money." />}
      {paid && (
        <>
          <Form.Separator />
          <Form.Description title="Price" text={pinMath(paid.perRefreshMicros, seconds)} />
          <Form.TextField
            id="dailyCap"
            title="Daily Limit (USD)"
            defaultValue={usd(dayMax)}
            error={capError}
            onChange={() => setCapError(undefined)}
            info="Refreshes stop for the day when this pin reaches the limit. Your overall daily limit still applies."
          />
          <Form.Checkbox
            id="approve"
            label="Let this pin spend up to its daily limit on refreshes"
            defaultValue={false}
          />
          <Form.Description
            text={
              services.dailyCapMicros
                ? `Your overall daily limit of ${formatMicros(services.dailyCapMicros)} still applies.`
                : "Your overall daily limit is not set, so paid refreshes will not run until you set one."
            }
          />
        </>
      )}
    </Form>
  );
}
