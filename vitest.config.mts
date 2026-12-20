import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: { include: ["test/**/*.test.{ts,tsx}"] },
  resolve: { alias: { "@raycast/api": fileURLToPath(new URL("./test/raycast.ts", import.meta.url)) } },
});
