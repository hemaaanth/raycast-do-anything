import { existsSync } from "node:fs";
import { expect, it } from "vitest";
import manifest from "../package.json";

it("declares a source file for every command and pin slot", () => {
  for (const { name } of manifest.commands) expect(existsSync(`src/${name}.tsx`)).toBe(true);
  for (const { name } of manifest.widgets) expect(existsSync(`src/widgets/${name}.tsx`)).toBe(true);
});
