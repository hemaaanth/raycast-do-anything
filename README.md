# Do Anything

A Raycast extension that runs real-world tools through Monid and renders answers as native Raycast UI using OpenUI Lang 1.3.0. Every paid call stops at a price-checked Confirm screen, prints Monid's reported charge on a receipt, and can be pinned as a Raycast Root Search Widget.

**[Watch the 56-second demo](docs/demo.mp4)**: one request, one price-checked run, one receipt and one pinned widget, recorded live in Raycast.

## How it works

### 1. Ask

Type any request into Raycast (or select text in any app and run the **Ask About Selection** command to pass it as optional context). The agent discovers and inspects matching tools in Monid (`discover` → `inspect`) and picks the right calls.

![Ask screen](docs/shots/01-ask.png)

### 2. Confirm + real price

Free reads run immediately. Every paid call and every send pauses on one small Confirm screen filled from Monid `inspect`: the tool with its icon, the input in a few words, and one price tag. A fixed-price tool shows an **Exact** tag. A tool billed per result shows an **Est.** tag, and **Inspect Details** (⌘I) says that an estimate is not a hard limit. ⌘I also shows every input and the full message before a send. Press ↵ and the run starts at once in the Working list. The extension then renders the result as native Raycast components and shows the charge that Monid reports.

![Confirm screen](docs/shots/03-confirm.png)
![Working screen after approval](docs/shots/02-working.png)
![Native OpenUI answer screen](docs/shots/04-answer.png)
![Monid billing receipt](docs/shots/05-receipt.png)

### 3. Pin to Root Search

Turn any answer into a live Raycast v2.16 Root Search Widget across three fixed slots (**Pinned Answer 1** through **Pinned Answer 3**). Each refresh re-runs the saved OpenUI `Query` (the underlying Monid tool call) directly, using zero LLM tokens per refresh. Each tile prints real values from that call as text: a short series shows as numbers, and a chart also prints its range. Paid pins require one-time approval showing cost per refresh and per day, with a 15-minute minimum interval.

![Pin configuration form](docs/shots/06-pin.png)
![Live widget in Raycast Root Search](docs/shots/07-widget.png)

## Why this is not a chat box

The agent outputs OpenUI Lang instead of prose paragraphs. The extension parses that output with `@openuidev/lang-core` `1.3.0` and maps it directly onto Raycast's native `List`, `Detail`, `Grid`, `Form`, and `ActionPanel` components.

There is no web view and no scrolling chat transcript. Actions live in Raycast's native action panel, prices live in a native confirmation screen, and recurring checks move out of the command window into Raycast Root Search Widgets.

## Real Monid usage

The runs below executed live on macOS with Anthropic `claude-sonnet-5-5` and live Monid, in Raycast and through the product's CLI entrypoint (the CLI shares the agent loop and core with the Raycast extension). Every cost comes from Monid's `billing.reportedCost`; the model never writes a cost figure.

| Monid tool | Reported cost | Live outcome |
| :--- | :--- | :--- |
| `crawl4ai /open-meteo/forecast` | `$0.00095` | Paid forecast read confirmed and billed |
| `surf /search/web` | `$0.006` | Paid web search confirmed and billed |
| `jinko /flights/schedule` | `$0.00` | Free flight schedule read (no Confirm screen needed) |
| `agentmail /create-inboxes` | `$1.00` (one time) | Sending inbox provisioned with Confirm screen |
| `agentmail /send-messages` | `$0.001` | Email sent to the owner's own address. The owner confirmed the first one arrived; it landed in spam |

### Verification status

Checked on Dec 20, 2026.

- **Live in Raycast 2.18.1 on a real Mac:** every screen above ran against live Monid with real charges: Ask, Confirm, Working, the native answer, the receipt, the pin form and the Root Search widget. The screenshots are from those runs.
- **Live email:** a real email was sent from the Confirm screen in Raycast to the owner's own address. Monid reported the run as completed and charged `$0.001`. The owner confirmed that an earlier send through the CLI arrived. That first email from the new sender landed in spam.
- **Ask About Selection:** tried live both ways. With text selected in another app, the text shows as context. With nothing selected, the extension says so and offers the clipboard text.
- **Closing mid-run:** after approval, pressing ↵ again, leaving the Working list, and closing the whole Raycast window were each tried live. Each time there was exactly one run, and its receipt was recorded.
- **Automated checks:** `typecheck`, `lint`, 390 tests and the Raycast build pass on macOS.
- **Tested with recorded responses only:** recovery when the response to the one-time inbox purchase is lost. A live test costs $1.00 per try.
- **In the code, not tested live:** sends to a phone number, the Raycast AI and OpenAI-compatible providers, and Replay (the offline mode used when no Monid key is set). All live runs used the Anthropic provider.
- **Known limit:** a number appears without a unit when the Monid tool reports none. The weather tool is one such tool. The extension never adds a unit by itself.

## Safety rules

- **Confirm before every charge or send:** Free reads run directly. Every paid tool call and every outbound send requires explicit confirmation showing the price from Monid `inspect` (an **Exact** price, or an **Est.** price for tools billed per result).
- **Hard-locked recipient:** Outbound email goes only to the owner's email configured in preferences. Core code fills the recipient; the model cannot pick or override it.
- **User-capped daily spend:** Set **Daily Spend Limit (USD)** in extension preferences. Leaving it blank restricts the extension to free calls only.
- **Bounded widget refreshes:** Paid Root Search Widgets require one-time approval displaying per-refresh and per-day cost and enforce a 15-minute minimum refresh interval.
- **Truthful receipts:** A receipt shows only a charge that Monid reports: `billing.reportedCost`, or the run record's `cost` when that field is absent. The receipt names its source. If Monid reports nothing, it says "not reported". Model output is never a cost.

## Run it

**Requirements:** macOS with Raycast (v2.16+ for Root Search Widgets) and Node `22.22.2+`.

```bash
npm ci
npm run dev
```

Configure these extension preferences in Raycast:

- **Monid API Key**
- **AI Provider** *(live runs today used Anthropic `claude-sonnet-5-5`)*
- **Anthropic API Key**
- **Your Email** *(recipient for outbound sends)*
- **Daily Spend Limit (USD)** *(leave blank for free calls only)*

## Check it without Raycast

The same agent and core run from Node. These commands read metadata and start no run.

```sh
export MONID_API_KEY=...
npm run cli -- discover "daily weather forecast"
npm run cli -- inspect crawl4ai /open-meteo/forecast
npm run cli -- wallet
npm run cli -- receipts
```

`npm run cli -- ask "Weather in New York for 3 days"` runs the full agent. It prints the tool, the input and the price, and waits for a typed `yes` before any paid run. Set `ANTHROPIC_API_KEY` and `DAILY_SPEND_CAP_USD` first. The CLI keeps its own receipts and spend limit under `~/.config/raycast-do-anything/cli`.

Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` to repeat the checks.

## License

MIT
