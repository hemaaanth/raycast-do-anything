// Exercise the real CLI and stdin pipe without making network calls.
import "../cli/agentmail-fetch.mjs";
import { readFileSync } from "node:fs";

const load = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
const weather = load("../core/fixtures/i-weather.json");
const forecast = load("./fixtures/run-crawl4ai-open-meteo-forecast.json");
const cards = load("../core/fixtures/d2-email.json");
const email = "agentmail/send-messages";
const tool = weather.provider + weather.endpoint;
const script = [
  { action: "discover", q: "weather" },
  { action: "inspect", tool },
  { action: "run", tool, input: forecast.input },
  { action: "inspect", tool: email },
  { action: "run", tool: email, input: { body: { subject: "Report", text: "Done" } } },
];
const agentmail = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (url.endsWith("/v1/messages")) {
    const delta = { type: "text_delta", text: JSON.stringify(script.shift()) };
    return new Response(
      "data: " + JSON.stringify({ type: "content_block_delta", delta }) + '\n\ndata: {"type":"message_stop"}\n\n',
    );
  }
  if (url.endsWith("/discover/endpoints")) return Response.json({ ...cards, items: [weather, ...cards.items] });
  if (JSON.parse(init.body).provider === weather.provider)
    return Response.json(url.endsWith("/inspect") ? weather : forecast);
  return agentmail(url, init);
};
