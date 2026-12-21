// Live polish round: Confirm shows every Monid note in full, and an answer has exactly one Pin action.
import { readFileSync } from "node:fs";
import { isValidElement, type ReactElement } from "react";
import { describe, expect, it, vi } from "vitest";
import { Action, Keyboard } from "@raycast/api";
import type { ToolDescriptor } from "../../src/core/contracts";
import { evaluate, type EvaluatedProgram } from "../../src/openui";
import { OpenUIScreen } from "../../src/render";
import { withoutProgramPin } from "../../src/ui/answer";
import { confirmMarkdown, priceNotes } from "../../src/ui/ConfirmView";
import { priceBlock } from "../../src/ui/wording";
import run from "../core/fixtures/r0-photon-platforms-list.json";

vi.mock("@raycast/api", () => {
  const component = (name: string, children: Record<string, unknown> = {}) =>
    Object.assign(() => null, { displayName: name }, children);
  const Metadata = component("Metadata", { Label: "Label", Separator: "Separator" });
  const Detail = component("Detail", { Metadata });
  const row = { Item: component("Item", { Detail }), Section: "Section", EmptyView: "EmptyView" };
  return {
    List: component("List", row),
    Grid: component("Grid", row),
    Detail,
    Icon: { Pin: "pin", Globe: "globe", Clipboard: "clipboard", Receipt: "receipt" },
    Keyboard: { Shortcut: { Common: { Pin: { modifiers: ["cmd", "shift"], key: "p" } } } },
    ActionPanel: component("Actions", { Section: "Group" }),
    Action: component("Action", { Push: "Push", SubmitForm: "Submit" }),
    Form: component("Form", { TextField: "Text" }),
  };
});

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const fixture = (name: string) => JSON.parse(read(`test/core/fixtures/${name}.json`)) as ToolDescriptor;

describe("Confirm: Monid notes", () => {
  const confirm = (name: string) => {
    const tool = fixture(name);
    const price = priceBlock({ kind: "exact", amountMicros: 1000 }, 1, tool.price?.type);
    return { tool, md: confirmMarkdown({ tool, input: {}, isSend: false, running: false, price } as never) };
  };

  it("lists every note in full in the body, right under the price", () => {
    for (const name of ["i-weather", "i-agentmail-send"]) {
      const { tool, md } = confirm(name);
      const notes = priceNotes(tool);
      expect(notes.length).toBeGreaterThan(0);
      for (const note of notes) expect(md).toContain(`- ${note}`);
      // The notes sit between the price and the "What will be sent" part.
      expect(md.indexOf(notes[0])).toBeGreaterThan(md.indexOf("**"));
    }
    expect(confirm("i-agentmail-send").md).toContain(
      "- One email per recipient — billed per address across to/cc/bcc.",
    );
    expect(confirm("i-weather").md).toContain("- One price per call, whatever the inputs.");
  });

  it("keeps notes out of metadata labels, which Raycast cuts in the middle", () => {
    expect(read("src/ui/ConfirmView.tsx")).not.toContain("Monid Note");
  });
});

describe("Answer: one Pin action", () => {
  const tool = run.provider + run.endpoint;
  const options = {
    mode: "interactive",
    tools: [tool],
    queryRunner: async () => ({ data: run.output, fromCache: false, fetchedAt: Date.parse(run.completedAt) }),
  } as const;
  const withPin = `root = List("Channels", @Each(q.platforms,"r",Item(r.displayName,r.type,"Globe",[r.type],null,[Copy(r.description), Pin()])), [Pin()])
q = Query("${tool}", {})`;
  const withoutPin = `root = Detail("Channel", q.platforms[0].description, [], [Copy(q.platforms[0].description)])
q = Query("${tool}", {})`;

  // The same app action AnswerView adds to every ready answer.
  const appPin = (
    <Action title="Pin to Root Search" icon="pin" shortcut={Keyboard.Shortcut.Common.Pin} onAction={() => undefined} />
  );

  /** Every React element in a tree, including elements passed in props such as `actions`. */
  function elements(node: unknown, out: ReactElement[] = []): ReactElement[] {
    if (Array.isArray(node)) for (const child of node) elements(child, out);
    else if (isValidElement(node)) {
      out.push(node);
      for (const value of Object.values(node.props as Record<string, unknown>)) elements(value, out);
    }
    return out;
  }
  const panels = (node: unknown) =>
    elements(node).filter((e) => (e.type as { displayName?: string }).displayName === "Actions");
  const pins = (panel: ReactElement) =>
    elements(panel)
      .map((e) => e.props as Record<string, unknown>)
      .filter((props) => props.title === "Pin to Root Search");
  const render = (program: EvaluatedProgram) =>
    panels(OpenUIScreen({ program: withoutProgramPin(program), onIntent: () => undefined, appActions: appPin }));

  it("shows exactly one Pin to Root Search, with the Pin shortcut, with or without a program Pin", async () => {
    for (const text of [withPin, withoutPin]) {
      const found = render(await evaluate(text, options));
      expect(found.length).toBeGreaterThan(0);
      for (const panel of found) {
        const list = pins(panel);
        expect(list).toHaveLength(1);
        expect(list[0].shortcut).toEqual(Keyboard.Shortcut.Common.Pin);
      }
    }
  });

  it("removes only Pin nodes from the program and keeps the original intact", async () => {
    const program = await evaluate(withPin, options);
    const before = JSON.stringify(program.root);
    const json = JSON.stringify(withoutProgramPin(program).root);
    expect(json).not.toContain('"typeName":"Pin"');
    expect(json).toContain('"typeName":"Copy"');
    expect(JSON.stringify(program.root)).toBe(before);
    expect(before).toContain('"typeName":"Pin"');
  });

  it("AnswerView passes the Pin-free program and has one Pin action with the Pin shortcut", () => {
    const source = read("src/ui/AnswerView.tsx");
    expect(source).toContain("program={screen}");
    expect(source.match(/title="Pin to Root Search"/g)).toHaveLength(1);
    expect(source).toMatch(/title="Pin to Root Search"[^>]*shortcut=\{Keyboard\.Shortcut\.Common\.Pin\}/);
  });
});
