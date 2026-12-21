import { evaluate, type EvaluationContext, isElementNode, type ASTNode, type ElementNode } from "@openuidev/lang-core";
import { OpenUIError } from "./types";

const collections = new Set(["Each", "Sort", "Filter", "Count", "First", "Last", "Min", "Max", "Sum", "Avg"]);

function keys(value: unknown) {
  if (Array.isArray(value)) return "array";
  if (!value || typeof value !== "object") return "none";
  return (
    Object.keys(value)
      .filter((key) => /^[\w-]{1,64}$/.test(key))
      .slice(0, 16)
      .join(", ") || "none"
  );
}

// Follow literal query paths only. Loop variables and optional row fields are
// resolved per item and may legitimately be absent on individual results.
function checkSource(node: ASTNode, values: ReadonlyMap<string, unknown>) {
  const parts: (string | number)[] = [];
  while (node.k === "Member" || node.k === "Index") {
    if (node.k === "Member") parts.push(node.field);
    else if (node.index.k === "Num" || node.index.k === "Str") parts.push(node.index.v);
    else return;
    node = node.obj;
  }
  if (node.k !== "RuntimeRef" || !values.has(node.n)) return;
  const data = values.get(node.n);
  let value = data;
  let path = node.n;
  for (const part of parts.reverse()) {
    path += typeof part === "number" ? "[" + part + "]" : "." + part;
    if (Array.isArray(value) && typeof part === "string") {
      if (!value.length) return;
      value = value.flatMap((row) => (row && Object.hasOwn(row, part) ? [row[part]] : []));
      if (Array.isArray(value) && !value.length) value = undefined;
    } else {
      value =
        value && typeof value === "object" && Object.hasOwn(value, part)
          ? (value as Record<string, unknown>)[part]
          : undefined;
    }
    if (value === undefined)
      throw new OpenUIError("INVALID", path + " is missing. Top-level keys: " + keys(data) + ".");
    if (value === null) return;
  }
  if (value != null && !Array.isArray(value))
    throw new OpenUIError("INVALID", path + " is not an array. Top-level keys: " + keys(data) + ".");
}

// lang-core joins a missing operand as "". Inspect the actual operands of
// direct text expressions before that information is lost. Leave conditional
// branches and scoped @Each expressions to the evaluator.
function checkJoin(value: unknown, ctx: EvaluationContext, path: string) {
  const join = value as ASTNode | undefined;
  if (join?.k !== "BinOp" || join.op !== "+") return;
  for (const part of [join.left, join.right]) {
    if (part.k === "BinOp") {
      checkJoin(part, ctx, path);
      continue;
    }
    if (part.k !== "Null" && part.k !== "Member" && part.k !== "Index" && part.k !== "RuntimeRef") continue;
    const operand = evaluate(part, ctx);
    if (operand == null)
      throw new OpenUIError("INVALID", path + " joins a missing field. Pick a scalar field or supply a fallback.");
    checkTextSlot(operand, path);
  }
}

// Run inside the same bounded evaluation as the screen. Visit parser nodes,
// never interpreting a tool result as program syntax.
export function checkBindings(
  root: ElementNode | null,
  values: ReadonlyMap<string, unknown>,
  ctx: EvaluationContext,
) {
  const stack: unknown[] = [root];
  const seen = new Set<object>();
  while (stack.length) {
    const entry = stack.pop();
    if (!entry || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
    if (isElementNode(entry)) {
      const title = typeof entry.props.title === "string" ? " '" + entry.props.title.slice(0, 48) + "'" : "";
      for (const key of textSlots[entry.typeName] ?? [])
        checkJoin(entry.props[key], ctx, entry.typeName + title + "." + key);
    }
    const node = entry as ASTNode;
    if (node.k === "Comp" && collections.has(node.name) && node.args?.[0]) checkSource(node.args[0], values);
    for (const child of Object.values(entry)) stack.push(child);
  }
}

function hasRow(value: unknown): boolean {
  if (!isElementNode(value)) return false;
  if (value.typeName === "Section") return Array.isArray(value.props.items) && value.props.items.some(hasRow);
  const title = value.props.title;
  return (
    ["Item", "Picture"].includes(value.typeName) &&
    (isElementNode(title) || !/^(?:null|undefined|—)?$/i.test(String(title ?? "").trim()))
  );
}

export function checkRows(root: ElementNode | null, values: ReadonlyMap<string, unknown>) {
  if (!root || !["List", "Grid"].includes(root.typeName)) return;
  if (Array.isArray(root.props.items) && root.props.items.some(hasRow)) return;
  for (const [name, data] of values) {
    if (data && typeof data === "object" && Object.keys(data).length) {
      throw new OpenUIError(
        "INVALID",
        root.typeName +
          " has no visible items. Check the collection, filter and title fields for " +
          name +
          ". Top-level keys: " +
          keys(data) +
          ". Use Detail if there are no matches.",
      );
    }
  }
}

// Sentinel words are valid prose. Only match them as a whole display value.
export const brokenText = /\[object Object\]|^\s*(?:undefined|null|NaN)\s*$/;

const textSlots: Record<string, string[]> = {
  List: ["title"],
  Grid: ["title"],
  Form: ["title"],
  Section: ["title", "subtitle"],
  Detail: ["title", "markdown"],
  Item: ["title", "subtitle"],
  Picture: ["title", "subtitle"],
  Meta: ["title", "value"],
  Tags: ["title"],
  Link: ["title", "text"],
  Tag: ["value"],
  Accessory: ["value"],
  Field: ["title"],
  Icon: ["name"],
  Entry: ["title", "value"],
};

function checkTextSlot(value: unknown, path: string) {
  if (value == null) return;
  if (isElementNode(value) && value.typeName === "Format") {
    const input = value.props.value;
    if (Array.isArray(input) && (value.props.kind === "minimum" || value.props.kind === "time")) {
      for (const part of input) checkTextSlot(part, path);
    } else checkTextSlot(input, path);
    return;
  }
  if (isElementNode(value) && value.typeName === "Tag") return;
  if (typeof value === "object") {
    const shape = Array.isArray(value) ? "an array" : "an object with keys " + keys(value);
    throw new OpenUIError("INVALID", path + " got " + shape + ". Pick a scalar field or use Format.");
  }
  if (
    (typeof value === "number" && !Number.isFinite(value)) ||
    (typeof value === "string" && value.includes("[object Object]"))
  ) {
    throw new OpenUIError(
      "INVALID",
      path + " contains a missing field or object. Pick a scalar field. Use Format alone without concatenation.",
    );
  }
}

export function checkText(root: ElementNode | null) {
  function visit(node: unknown, tile?: unknown) {
    if (!isElementNode(node)) return;
    const { typeName, props } = node;
    const title = typeof props.title === "string" && !brokenText.test(props.title) ? props.title.slice(0, 48) : "";
    const path = typeName + (title ? " '" + title + "'" : "");
    for (const key of textSlots[typeName] ?? []) {
      if (typeName === "Entry" && key === "value" && (tile === "Charts" || tile === "Media")) continue;
      checkTextSlot(props[key], path + "." + key);
    }
    if (typeName === "Item" && Array.isArray(props.accessories)) {
      for (const item of props.accessories) if (!isElementNode(item)) checkTextSlot(item, path + ".accessories");
    }
    for (const key of ["items", "metadata", "accessories", "fields", "news", "tile", "detail", "icon", "value"]) {
      const child = props[key];
      const kind = typeName === "Tile" ? props.kind : tile;
      if (Array.isArray(child)) for (const item of child) visit(item, kind);
      else visit(child, kind);
    }
  }
  visit(root);
}
