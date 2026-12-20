import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";

it("explains the missing key in one line before making requests", () => {
  const result = spawnSync(process.execPath, ["--import", "tsx", "src/cli/index.ts", "discover", "weather"], {
    env: { ...process.env, MONID_API_KEY: "" },
    encoding: "utf8",
  });
  expect(result.status).toBe(1);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("Set MONID_API_KEY to use live Monid tools.\n");
});
