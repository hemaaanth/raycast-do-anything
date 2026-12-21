// Exercise the real CLI and stdin pipe without making network calls.
import "../cli/agentmail-fetch.mjs";
import { readFileSync } from "node:fs";

const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const weather = load("../core/fixtures/i-weather.json");
const forecast = load("./fixtures/run-crawl4ai-open-meteo-forecast.json");
const free = load("../core/fixtures/i-photon-platforms-list.json");
const platforms = load("../core/fixtures/r0-photon-platforms-list.json");
const freeTool = free.provider + free.endpoint;
const cards = load("../core/fixtures/d2-email.json");
const email = "agentmail/send-messages";
const tool = weather.provider + weather.endpoint;
const script = [
  { action: "discover", queries: ["local conditions", "messaging platforms"] },
  { action: "inspect", tools: [tool, freeTool] },
  {
    action: "run",
    runs: [
      { tool, input: forecast.input, purpose: "Local conditions" },
      { tool: freeTool, input: {}, purpose: "Available platforms" },
    ],
  },
  { action: "inspect", tool: email },
  { action: "run", tool: email, input: { body: { subject: "Report", text: "Done" } } },
];
if (process.env.SCRIPT_MODE) {
  const limits = [{ tool: freeTool, maxCalls: 1 }];
  if (process.env.SCRIPT_MODE === "paid") limits.push({ tool, maxCalls: 2 });
  const header = JSON.stringify({ action: "script", purpose: "Check available results", tools: limits });
  const read = 'const data = await monid.run("' + freeTool + '", {});';
  const second =
    limits.length > 1
      ? 'if (data.platforms.length) await monid.run("' + tool + '",' + JSON.stringify(forecast.input) + ");"
      : "";
  script.splice(
    2,
    3,
    header + "\n" + read + second + " return data.platforms.length;",
    '{"action":"render"}\nroot = Detail("First", q.platforms[0].displayName)\nq = Query("' + freeTool + '", {}, {})',
  );
}
const agentmail = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (url.endsWith("/v1/messages")) {
    const turn = script.shift();
    const delta = { type: "text_delta", text: typeof turn === "string" ? turn : JSON.stringify(turn) };
    return new Response(
      "data: " + JSON.stringify({ type: "content_block_delta", delta }) + '\n\ndata: {"type":"message_stop"}\n\n',
    );
  }
  if (url.endsWith("/discover/endpoints")) return Response.json({ ...cards, items: [weather, free, ...cards.items] });
  if (JSON.parse(init.body).provider === free.provider)
    return Response.json(url.endsWith("/inspect") ? free : platforms);
  if (JSON.parse(init.body).provider === weather.provider)
    return Response.json(url.endsWith("/inspect") ? weather : forecast);
  return agentmail(url, init);
};
