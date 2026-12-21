import { isElementNode, type ASTNode, type ElementNode } from "@openuidev/lang-core";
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

// Run inside the same bounded evaluation as the screen. Visit parser nodes,
// never interpreting a tool result as program syntax.
export function checkCollections(root: ElementNode | null, values: ReadonlyMap<string, unknown>) {
  const stack: unknown[] = [root];
  const seen = new Set<object>();
  while (stack.length) {
    const entry = stack.pop();
    if (!entry || typeof entry !== "object" || seen.has(entry)) continue;
    seen.add(entry);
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
