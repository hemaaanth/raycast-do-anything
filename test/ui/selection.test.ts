// Opening "Do Anything" must never read the selection. Only the no-view "Ask About Selection" command does.
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { launchSelection, maxSelection, selectionContext } from "../../src/ui/ask";

const raycast = vi.hoisted(() => ({
  getSelectedText: vi.fn<() => Promise<string>>(),
  launchCommand: vi.fn<(options: unknown) => Promise<void>>(async () => undefined),
}));
vi.mock("@raycast/api", () => ({ LaunchType: { UserInitiated: "userInitiated" }, ...raycast }));

const root = fileURLToPath(new URL("../../", import.meta.url));

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) ? [path] : [];
  });
}

/** Source without comments, so a comment that names the call does not count as a use. */
const code = (path: string) =>
  readFileSync(path, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("selection", () => {
  beforeEach(() => {
    raycast.getSelectedText.mockReset();
    raycast.launchCommand.mockClear();
  });

  it("is read only by the no-view Ask About Selection command", () => {
    const users = sourceFiles(join(root, "src"))
      .filter((path) => code(path).includes("getSelectedText"))
      .map((path) => relative(root, path));
    expect(users).toEqual(["src/ask-about-selection.tsx"]);
    const manifest = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      commands: { name: string; mode: string; icon?: string }[];
    };
    expect(manifest.commands.find((c) => c.name === "ask-about-selection")?.mode).toBe("no-view");
    for (const command of manifest.commands) expect(command.icon).toBe("icon.png");
  });

  it("opens Do Anything with the trimmed selection", async () => {
    raycast.getSelectedText.mockResolvedValue("  Draft reply to the team  \n");
    const { default: command } = await import("../../src/ask-about-selection");
    await command();
    expect(raycast.launchCommand).toHaveBeenCalledWith({
      name: "do-anything",
      type: "userInitiated",
      context: { selection: "Draft reply to the team" },
    });
  });

  it("still opens Do Anything when nothing is selected", async () => {
    raycast.getSelectedText.mockRejectedValue(new Error("Cannot copy selected text from frontmost application."));
    const { default: command } = await import("../../src/ask-about-selection");
    await command();
    expect(raycast.launchCommand).toHaveBeenCalledWith({
      name: "do-anything",
      type: "userInitiated",
      context: { noSelection: true },
    });
    raycast.getSelectedText.mockResolvedValue("   \n ");
    await command();
    expect(raycast.launchCommand).toHaveBeenLastCalledWith(expect.objectContaining({ context: { noSelection: true } }));
  });

  it("reads the selection from launchContext and ignores anything else", () => {
    expect(launchSelection({ selection: " Notes \n" })).toEqual({ selection: "Notes", noSelection: false });
    expect(launchSelection({ noSelection: true })).toEqual({ selection: undefined, noSelection: true });
    expect(launchSelection({ pinId: "pin_1" })).toEqual({ selection: undefined, noSelection: false });
    expect(launchSelection(undefined)).toEqual({ noSelection: false });
    expect(launchSelection({ selection: 42 })).toEqual({ selection: undefined, noSelection: false });
  });

  it("caps long selections", () => {
    const long = "a".repeat(maxSelection + 500);
    expect(selectionContext(long).selection).toHaveLength(maxSelection);
  });
});
