import { expect, it } from "vitest";
import { buildSystemPrompt, examples } from "../../src/openui/library";
import { evaluate } from "../../src/openui";

it("teaches native Raycast design using only the four current examples", () => {
  const prompt = buildSystemPrompt({ tools: [] });
  expect(prompt).not.toMatch(/weather|forecast|mock query defaults|root = Root\(|output only statements that changed/i);
  expect(prompt.match(/^root = \w+/gm)).toMatchInlineSnapshot(`
    [
      "root = Detail",
      "root = List",
      "root = Grid",
      "root = Form",
    ]
  `);
  for (const term of [
    "## Raycast design",
    "Format(",
    "Divider()",
    "Tags(",
    "Icon(",
    "Link(",
    "lowestOf",
    "Never guess units",
    "Email me this brief",
    "Every result needs a tile",
  ])
    expect(prompt).toContain(term);
  expect(prompt).toContain('Never join values with "·" or "|".');
  expect(prompt).toContain("Put shared facts once in the list title.");
  expect(prompt.split("## Raycast design")[1].split("## Examples")[0]).not.toMatch(
    /flight|airline|route|nonstop|cabin|fare\b/i,
  );
  expect(examples.join("\n")).not.toMatch(/ · | \| /);
  expect(prompt.length).toBeLessThan(11000);
});

const tools = ["demo/profile", "demo/funding", "demo/news", "demo/routes", "demo/images"];
it.each(["Detail", "List", "Grid", "Form"])("evaluates the %s design example without warnings", async (kind) => {
  const source = examples.find((example) => example.startsWith("root = " + kind + "("))!;
  const program = await evaluate(source, {
    mode: "preview",
    tools,
    queryRunner: async () => ({
      data: {
        name: "Name",
        description: "Description",
        url: "https://example.org",
        sectors: ["Software"],
        headcount: 25,
        raised_usd: 12000,
        stage: "SERIES_A",
        date: "2025-09-30",
        articles: [{ title: "Launch", url: "https://example.org/launch" }],
        currency: "USD",
        options: [
          {
            airline: "Airline",
            fare: 128,
            number: "A1",
            stops: 0,
            start: "10 AM",
            end: "12 PM",
            url: "https://example.org/ticket",
          },
        ],
        images: [{ title: "Tree", src: "https://example.org/tree.png", url: "https://example.org" }],
      },
      fetchedAt: 1,
      fromCache: true,
    }),
  });
  expect(program.warnings).toEqual([]);
  expect(program.root?.typeName).toBe(kind);
  if (kind === "List") {
    expect(program.root?.props.items).toMatchObject([{ props: { title: "Airline", subtitle: "A1" } }]);
  }
  expect(program.queries).toHaveLength(kind === "Detail" ? 3 : kind === "Form" ? 0 : 1);
});
