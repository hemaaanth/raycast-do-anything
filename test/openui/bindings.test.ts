import { expect, it, vi } from "vitest";
import { evaluate, queryKey } from "../../src/openui";
import trending from "../render/fixtures/trending.json";

const tool = "crawl4ai/github/trending";
const query = '\nq = Query("' + tool + '",{}, {})';
const queryRunner = vi.fn(async () => {
  throw new Error("Validation cannot run tools");
});
function validate(
  source: string,
  data: unknown = { data: { meta: {}, recipe: "trending", version: 1 }, rows: trending.rows },
) {
  return evaluate(source + query, {
    mode: "preview",
    queryRunner,
    tools: [tool],
    seed: { [queryKey({ tool, args: {} })]: { data, fromCache: false, fetchedAt: 1 } },
  });
}

it("requests repair for the observed extra data wrapper without re-running the read", async () => {
  const program = `root = List("Trending",items,[Pin()],tile)
items = @Each(q.data.rows, "r", Item(r.name, r.description, Icon("Code", "Blue"), [Tag(r.language, "Purple"), Accessory(r.stars_today + " today", "Star"), Accessory(r.stars, "Heart")], null, [Open(r.url), Copy(r.url)]))
tile = Tile("List", @Each(@Sort(q.data.rows, "stars_today", "desc"), "r", Entry(r.name,r.stars)))`;
  await expect(validate(program)).rejects.toMatchObject({
    code: "INVALID",
    message: "q.data.rows is missing. Top-level keys: data, rows.",
  });
  const fixed = await validate(program.replaceAll("q.data.rows", "q.rows"));
  expect(fixed.root?.props.items).toHaveLength(trending.rows.length);
  expect(queryRunner).not.toHaveBeenCalled();
});

it.each(["@Count(q.data.rows)", '@Count(@Sort(q.data.rows,"name"))', '@Count(@Filter(q.data.rows,"name","==","x"))'])(
  "checks missing collection in %s",
  async (expr) => {
    await expect(validate('root = Detail("Result","Results",[Meta("Count",' + expr + ")])")).rejects.toThrow(
      /q.data.rows is missing/,
    );
  },
);

it.each([
  'List("Results",@Each(q.rows,"r",Item(r.missing)))',
  'Grid("Results",@Each(@Filter(q.rows,"name","==","missing"),"r",Picture(r.name,r.url)))',
])("repairs empty screens for nonempty data", async (root) => {
  await expect(validate("root = " + root)).rejects.toThrow(/no visible items/);
});
it("allows optional null fields on individual rows", async () => {
  const result = await validate(
    'root = List("Results",@Each(q.rows,"r",Item(r.name,r.description,null,[Tag(r.category)])))',
    {
      rows: [
        { name: "A", description: null },
        { name: "B", category: null },
      ],
    },
  );
  expect(result.warnings).toEqual([]);
});

it("identifies the object in the Latest round metadata row", async () => {
  const data = { round: { amount: 300, currency: "USD", date: "2025-09-30" } };
  await expect(validate('root = Detail("Profile","Brief",[Meta("Latest round",q.round)])', data)).rejects.toThrow(
    /Latest round.*object.*amount, currency, date/,
  );
  await expect(
    validate('root = Detail("Profile","Brief",[Meta("Latest round",q.round+" Series F")])', data),
  ).rejects.toThrow(/Latest round/);
});

it.each([
  'Detail("Brief","Hello "+q.record)',
  'Detail("Brief","Summary",[Tags("Round",[Tag(q.record)])])',
  'Detail("Brief","Summary",[Link("Source",q.record,"https://example.org")])',
  'List("Rows",[Item(q.record)])',
  'List("Rows",[Item("Row",q.record)])',
  'List("Rows",[Item("Row",null,null,[Accessory(q.record)])])',
  'Detail("Brief","Summary",[],[],Tile("List",[Entry("Row",q.record)]))',
])("repairs invalid display slots in %s", async (root) => {
  await expect(validate("root = " + root, { record: { amount: 1 } })).rejects.toMatchObject({ code: "INVALID" });
  await expect(validate("root = " + root, { record: [{ amount: 1 }] })).rejects.toMatchObject({ code: "INVALID" });
});

it.each(["[object Object]", Number.NaN, Infinity, -Infinity])(
  "rejects a broken text slot %s during repair",
  async (record) => {
    await expect(validate('root = Detail("Brief","Intro",[Meta("Value",q.record)])', { record })).rejects.toMatchObject(
      { code: "INVALID" },
    );
  },
);

it("checks a missing operand at the join and accepts words from real data", async () => {
  for (const data of [{}, { stage: null }]) {
    await expect(validate('root = Detail("Brief","Series "+q.stage)', data)).rejects.toThrow(/joins a missing field/);
  }
  expect(
    (await validate('root = Detail("Brief","Series "+q.stage)', { stage: "undefined" })).root?.props.markdown,
  ).toBe("Series undefined");
});
