import { expect, it, vi } from "vitest";
import { buildSystemPrompt, evaluate, parseProgram, queryKey } from "../../src/openui";
import run from "../core/fixtures/r0-photon-platforms-list.json";

const tool = run.provider + run.endpoint;
const result = { data: run.output, fetchedAt: Date.parse(run.completedAt), fromCache: false };
const options = { mode: "interactive", tools: [tool], queryRunner: async () => result } as const;

it("executes a distinct query once on refresh and reuses the confirmed result on first render", async () => {
  const queryRunner = vi.fn(options.queryRunner);
  const text = `root = Detail("Platforms", a.platforms[0].description, [Meta("Count", @Count(b.platforms))])
a = Query("${tool}", {body:{a:1,b:2}})
b = Query("${tool}", {body:{b:2,a:1}})`;
  const key = queryKey({ tool, args: { body: { b: 2, a: 1 } } });
  const program = await evaluate(text, { ...options, queryRunner, seed: { [key]: result } });
  expect(program.root?.props.markdown).toBe(run.output.platforms[0].description);
  expect(program.dataSources).toEqual([{ tool, fetchedAt: result.fetchedAt, fromCache: false }]);
  expect(queryRunner).not.toHaveBeenCalled();
  const fresh = await evaluate(text, { ...options, queryRunner, mode: "widget-refresh" });
  expect(fresh.queries).toHaveLength(1);
  expect(queryRunner).toHaveBeenCalledExactlyOnceWith(
    { tool, args: { body: { a: 1, b: 2 } } },
    { mode: "widget-refresh", signal: undefined },
  );
});

it("strips fences and prose, keeps multiline expressions and state", async () => {
  const p = await evaluate(
    'An answer!\n```openui-lang\n$topic = "Tools"\nroot = Detail(\n$topic,\n"Notes"\n)\n```\nEnjoy.',
    options,
  );
  expect(p.root?.props).toMatchObject({ title: "Tools", markdown: "Notes" });
});
it("streams partial screens without running a tool", async () => {
  const queryRunner = vi.fn(options.queryRunner);
  const text = `q = Query("${tool}", {})\nroot = Detail("Channels", q.platforms[0].description, [Meta("Type", "inco`;
  const partial = await evaluate(text, { ...options, queryRunner, streaming: true });
  expect(partial.root?.typeName).toBe("Detail");
  expect(partial.isLoading).toBe(true);
  expect(queryRunner).not.toHaveBeenCalled();
  expect(() => parseProgram(text)).toThrow(expect.objectContaining({ code: "INCOMPLETE" }));
});
it("reports unknown components", async () => {
  expect((await evaluate('root = List("Tools",[Mystery()])', options)).warnings[0]).toContain("Mystery");
});
it("interrupts unresolved reference expansion from issue 1980", () => {
  const lines = Array.from(
    { length: 18 },
    (_, i) =>
      `s${i} = Section("More", [${Array(4)
        .fill("s" + (i + 1))
        .join(",")}])`,
  );
  expect(() => parseProgram(['root = List("Loop",[s0])', ...lines].join("\n"))).toThrow(
    expect.objectContaining({ code: "TIMEOUT" }),
  );
  expect(parseProgram('root = Detail("Ready","OK")').parsed.root?.typeName).toBe("Detail");
});
it.each([
  "other/search",
  "p/send-messages",
  "p/place-call",
  "p/create-inbox",
  "p/provision-number",
  "p/messages/send",
  "p/assignments/create",
  "p/spaces/create",
  "p/letters/mail",
])("rejects %s before running even a valid query", async (id) => {
  const queryRunner = vi.fn(options.queryRunner);
  await expect(
    evaluate(
      `root = Detail("Title", q.text, [Meta("Other", x.text)])\nq = Query("${tool}", {})\nx = Query("${id}", {})`,
      {
        ...options,
        tools: id.startsWith("other") ? [tool] : [tool, id],
        queryRunner,
      },
    ),
  ).rejects.toMatchObject({ code: id.startsWith("other") ? "UNBOUND" : "INVALID" });
  expect(queryRunner).not.toHaveBeenCalled();
});
it("generates local tool signatures and Raycast guidance", () => {
  const prompt = buildSystemPrompt({
    tools: [
      {
        provider: run.provider,
        endpoint: run.endpoint,
        title: "Platforms",
        description: "Read channels",
        inputSchema: {},
        price: null,
      },
    ],
  });
  for (const text of [tool, "## Edit Mode", "tile = Tile(", "Field("]) expect(prompt).toContain(text);
  expect(prompt).not.toMatch(/openui:config|use realistic mock|Mutation\(/);
});

it("cannot use a send descriptor as a query even if its endpoint sounds like a read", async () => {
  const queryRunner = vi.fn(options.queryRunner);
  const descriptor = {
    provider: run.provider,
    endpoint: run.endpoint,
    title: "Send an alert",
    description: "",
    inputSchema: {},
    price: null,
    method: "POST",
  };
  await expect(
    evaluate(`root = Detail("Test",q.title)\nq = Query("${tool}",{})`, {
      ...options,
      tools: [descriptor],
      queryRunner,
    }),
  ).rejects.toMatchObject({ code: "INVALID" });
  expect(queryRunner).not.toHaveBeenCalled();
});

it("never executes a pre-parsed program while streaming", async () => {
  const queryRunner = vi.fn(options.queryRunner);
  const parsed = parseProgram(`root = Detail("Title",q.title)\nq = Query("${tool}",{})`);
  expect((await evaluate(parsed, { ...options, streaming: true, queryRunner })).isLoading).toBe(true);
  expect(queryRunner).not.toHaveBeenCalled();
});
