// Removing old rows from the Ask screen: one recent request, all recent requests, and one pin slot.
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { MemoryKV } from "../../src/core/storage";
import { PinStore } from "../../src/pins/store";
import {
  clearRecents,
  forgetRequest,
  loadRecents,
  recentKey,
  rememberRequest,
  removePin,
  removeRecent,
} from "../../src/ui/ask";

const otherKeys = {
  "do-anything:receipts:v1": [{ runId: "run_1" }],
  "do-anything:ledger:v1": { spentMicros: 1000 },
  "do-anything:pin:v1:1": { id: "p1" },
};

async function seeded() {
  const kv = new MemoryKV();
  for (const [key, value] of Object.entries(otherKeys)) await kv.set(key, value);
  for (const text of ["Weather in Paris", "Trending repos", "Company dossier for vercel.com"])
    await rememberRequest(kv, text);
  return kv;
}

async function untouched(kv: MemoryKV) {
  for (const [key, value] of Object.entries(otherKeys)) expect(await kv.get(key)).toEqual(value);
}

describe("Remove from Recent", () => {
  it("drops one request, ignoring case, and keeps the order of the rest", () => {
    expect(removeRecent(["B", "a", "C"], " A ")).toEqual(["B", "C"]);
    expect(removeRecent(["B"], "x")).toEqual(["B"]);
  });

  it("forgets one stored request and nothing else", async () => {
    const kv = await seeded();
    await forgetRequest(kv, "trending repos");
    expect(await loadRecents(kv)).toEqual(["Company dossier for vercel.com", "Weather in Paris"]);
    await untouched(kv);
  });
});

describe("Clear All Recent", () => {
  it("empties the Recent list only", async () => {
    const kv = await seeded();
    await clearRecents(kv);
    expect(await loadRecents(kv)).toEqual([]);
    expect(await kv.get(recentKey)).toEqual([]);
    await untouched(kv);
  });
});

describe("Remove Pin", () => {
  it("frees the slot through the pin store after the person confirms", async () => {
    const kv = new MemoryKV();
    await kv.set("do-anything:pin:v1:1", { id: "p1" });
    await kv.set("do-anything:pin:v1:2", { id: "p2" });
    await kv.set("do-anything:receipts:v1", [{ runId: "run_1" }]);
    const confirm = vi.fn(async () => true);
    expect(await removePin(new PinStore(kv), 2, confirm)).toBe(true);
    expect(confirm).toHaveBeenCalledOnce();
    expect(await kv.get("do-anything:pin:v1:2")).toBeUndefined();
    expect(await kv.get("do-anything:pin:v1:1")).toEqual({ id: "p1" });
    expect(await kv.get("do-anything:receipts:v1")).toEqual([{ runId: "run_1" }]);
    // The widget reads the slot from the same store; with no record it shows its empty state.
    expect(await new PinStore(kv).getPin(2)).toBeUndefined();
  });

  it("does nothing when the person cancels", async () => {
    const pins = { clearPin: vi.fn(async () => undefined) };
    expect(await removePin(pins, 3, async () => false)).toBe(false);
    expect(pins.clearPin).not.toHaveBeenCalled();
  });
});

describe("Ask screen wiring", () => {
  const source = readFileSync(new URL("../../src/do-anything.tsx", import.meta.url), "utf8");

  it("offers the three destructive actions with their shortcuts", () => {
    for (const [title, keys] of [
      ["Remove from Recent", '{ modifiers: ["ctrl"], key: "x" }'],
      ["Clear All Recent", '{ modifiers: ["ctrl", "shift"], key: "x" }'],
      ["Remove Pin", '{ modifiers: ["ctrl"], key: "x" }'],
    ]) {
      const at = source.indexOf(`title="${title}"`);
      expect(at).toBeGreaterThan(-1);
      const action = source.slice(at, at + 400);
      expect(action).toContain("Action.Style.Destructive");
      expect(action).toContain(keys);
    }
  });

  it("asks before removing a pin and updates the lists in place", () => {
    expect(source).toContain("confirmAlert(");
    expect(source).toContain("Alert.ActionStyle.Destructive");
    expect(source).toMatch(/setRecents\(\(list\) => removeRecent\(list, text\)\)/);
    expect(source).toMatch(/setPins\(\(list\) => list\.map\(\(pin\) => \(pin\.slot === slot \? \{ slot \} : pin\)\)\)/);
  });
});
