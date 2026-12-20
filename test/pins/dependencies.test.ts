import { readdirSync, readFileSync } from "node:fs";
import { expect, it } from "vitest";

it("does not import the agent or an LLM provider anywhere in the pin path", () => {
  for (const dir of ["pins", "widgets"]) {
    const root = new URL(`../../src/${dir}/`, import.meta.url);
    for (const file of readdirSync(root, { recursive: true, encoding: "utf8" }).filter((name) =>
      /\.tsx?$/.test(name),
    )) {
      const source = readFileSync(new URL(file, root), "utf8");
      expect(source, file).not.toMatch(
        /["'][^"'\n]*(?:\/agent(?:\/|["'])|\/llm(?:\/|["'])|@anthropic-ai\/|openai["'])/i,
      );
      expect(source, file).not.toMatch(/\bAI\s*\.\s*ask\s*\(|\bimport\s*\{[^}]*\b(?:AI|useAI)\b[^}]*\}/);
    }
  }
});
