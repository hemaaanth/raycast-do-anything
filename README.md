# Do Anything

A Raycast extension that turns one request into the right native screen. It finds real tools on Monid at run time, runs several of them together behind one price-checked Confirm, and draws the result with OpenUI Lang as native Raycast UI. Any answer can become a live Root Search Widget that refreshes with zero LLM tokens.

**[Watch the demo](docs/demo.mp4)**: ask for a company dossier, approve three tools on one Confirm, ask a follow-up that emails the brief to yourself, run a chained script behind one capped Confirm, then pin a live flight watch to Root Search. Recorded live in Raycast.

**[See five live examples](https://hemaaanth.github.io/raycast-do-anything/)** on the landing page: each one with its request, the tools the agent chose, the price on Confirm, the charge Monid reported and the screens.

No data source is built in. There is no flights command and no company command in this code. The agent discovers each tool on Monid, reads its input schema and price, and writes the screen for the data that comes back. A tool that Monid adds tomorrow can be used without a change to this code. See [Real Monid usage](#real-monid-usage).

Entered in the **Application** track of [Burn The Chat](https://www.burnthechat.com/) and for **Best Use of Monid**.

## How it works

### 1. Ask

Type a request into Raycast, in plain words. Three starters show what one request can do: a company dossier, live fares, and what is trending on GitHub.

![Ask screen](docs/shots/01-ask.png)

### 2. One Confirm for many tools, with real prices

The agent calls Monid `discover` and `inspect`, then plans the runs. When a request needs several tools, they appear on **one** Confirm screen: each tool with its icon, its purpose in a few words, and its own price from Monid `inspect`. The section header shows the total. Press ↵ once. The tools run in parallel, and each row turns into a green check with the charge Monid reported and the time it took.

![One Confirm for several tools](docs/shots/02-confirm.png)
![Each tool reports its own charge and time](docs/shots/03-working.png)

Free reads skip Confirm. Sends never share a Confirm with other tools: each send gets its own screen with the full message.

### 3. The answer is a screen, not a paragraph

The model writes OpenUI Lang, not prose. The extension parses it with `@openuidev/lang-core` `1.3.0` and maps it onto Raycast's native `List`, `Detail`, `Grid`, `Form` and `ActionPanel`. A dossier gets the company logo, colored tags, clickable links and formatted numbers. A flight search gets one row per flight with the fare and a booking link.

![Company dossier built from three Monid tools](docs/shots/04-dossier.png)

Every charge lands in **Receipts**, with the figure Monid reported.

![Receipts](docs/shots/05-receipt.png)

### 4. Follow up without starting again

Press ⌘F on any answer. The search bar is the input, and ↵ sends it. The follow-ups the model wrote for this answer are one key away, for example **Email me this brief**. The questions of the session are listed on the left, and the current answer stays in view on the right. The new answer opens as its own native screen again. A send still stops at its own Confirm.

![Follow-up screen](docs/shots/04b-followup.png)

### 5. Pin it to Root Search

Any answer can be pinned to one of three Raycast Root Search Widget slots. A refresh re-runs the saved OpenUI `Query` (the Monid tool call) directly. No model is called, so a refresh costs zero LLM tokens. A paid pin needs one approval that shows the cost per refresh and per day, and refreshes at most every 15 minutes.

![Live flight list](docs/shots/06-flights.png)
![The same answer as a live Root Search widget](docs/shots/07-widget.png)

### 6. Chained reads behind one approval (code mode)

Some requests need one result before the next call can be made: *Find the top 3 trending GitHub repositories today, then look up the owner profile of each one*. For these the agent writes a short script instead of a fixed list of runs. The script calls `monid.run(tool, input)` and can loop over earlier results.

You still decide once. The Confirm lists each tool, its price per call and its call limit, with one "up to" total. Press ⌘⇧T to read the script before you approve it. Core code holds that total against the daily limit before the first call, and enforces the tool list, the call limits and the prices while the script runs. A send can never be part of a script. Each call gets its own receipt. In the recorded run the Confirm said up to $0.00059 for 1 + 3 calls; Monid charged $0.00059 in four receipts.

![One Confirm for a chained script](docs/shots/08-script-confirm.png)

## How this entry meets the judging criteria

The quoted words are from [burnthechat.com](https://www.burnthechat.com/). The Application track is judged on usefulness, interface fit and UX polish, each from 1 to 5.

| Criterion | What Do Anything does | Evidence in this repo |
| --- | --- | --- |
| **Usefulness.** "It solves a real problem." "Build something useful that people come back to." | One request replaces several data subscriptions and browser tabs. A company dossier from three providers (funding, profile, news) cost **$0.00562** in the recorded run. A pinned answer stays live in Root Search, so you come back to fresh data each time you open Raycast, without asking again. | [Real Monid usage](#real-monid-usage), shots 04 and 07 |
| **Interface fit.** "The right screen for each answer." "Not a chat with a few components dropped in." | No answer is a chat bubble, and there is no web view. The model picks the screen for the data: a `Detail` with a metadata sidebar for a dossier, a `List` with fare tags for flights, a `Form` when a detail is missing, a Confirm screen for a charge or a send. A follow-up is typed into a native Raycast list that keeps the current answer in view, and its answer opens as a full screen again. The live part of an answer moves to a Root Search Widget. | Shots 02, 04, 04b, 06, 07; `src/render/`, `src/widgets/` |
| **UX polish.** "It feels finished." | One keypress approves several tools. Each row shows its real charge and time. Money, dates, durations and counts are formatted. Errors after a charge lead to the receipts. Recent requests and pins can be removed. | 694 tests in 41 files; the demo video; [Verification status](#verification-status) |
| "You tap and click, not just type." | After the first request, everything is a key or a click: ↵ to approve, Open, Copy, Pin, Show Receipts, and suggested follow-ups such as **Email me this brief** as one-key rows. | Demo video |
| "OpenUI has to do real work in your build." | OpenUI Lang is the only output format of the agent. `@openuidev/lang-core` `1.3.0` parses every answer. Each `Query` in a program is a real Monid tool call. The program is checked against the real result before it is shown. A pinned widget is the same saved program, run again without the model. | `src/openui/`, `src/pins/`, `test/openui/`, `test/pins/` |
| **Best Use of Monid.** "Show how you use Monid in your demo." | Every request in the demo runs Monid `discover` → `inspect` → `run`. Prices on Confirm come from `inspect`. Several Monid tools run in parallel under one approval and one daily spend limit. Receipts show `billing.reportedCost`. The email is sent through a Monid tool. A script can chain Monid tools, each result feeding the next call, behind one capped Confirm. Widgets refresh through Monid with no model. | [Real Monid usage](#real-monid-usage), [Safety rules](#safety-rules), `src/core/monid/` |

### What is new here

A normal Raycast extension has one author, one API and one fixed set of screens. This one has none of those:

- **Tools are found at run time.** Monid `discover` returns the tools. Monid `inspect` returns the input schema and the price. No data provider is hardcoded.
- **Several paid tools, one decision.** The Confirm screen lists every run and its price before anything is charged. A run that is not on the Confirm cannot execute.
- **Chained calls, one cap.** A script can feed one tool's result into the next call. The Confirm shows one "up to" total, and core code enforces it. Press ⌘⇧T on the Confirm to read the script before you approve it.
- **Every call leaves a receipt.** The Receipts command shows the charge Monid reported next to the tool that ran.
- **The screen is generated, but native.** OpenUI Lang is validated and mapped to real Raycast components.
- **The answer keeps living.** A pinned answer is a saved query, not saved text. It refreshes in Root Search without the model.
- **It can act, safely.** A send goes through Monid to one locked address, on its own Confirm, with its own receipt.

### Entry checklist

- Public repo with MIT license: this repo.
- Demo video of about one minute: [`docs/demo.mp4`](docs/demo.mp4).
- OpenUI does real work: see the table above.
- Monid is used live in the demo: see [Real Monid usage](#real-monid-usage).

## Real Monid usage

These runs executed live on macOS with Anthropic `claude-sonnet-5-5` and live Monid. The agent chose every tool at run time. Every cost is the figure Monid reported for that run; the model never writes a cost.

| Request | Tools the agent chose | Price on Confirm | Charge Monid reported |
| --- | --- | --- | --- |
| `Company dossier for vercel.com` | `defillama` `/pre-ipo/v1/raises`<br>`hunterio` `/companies/find`<br>`crawl4ai` `/google/news` | $0.0006 + $0.0049 + $0.00012<br>one Confirm, total $0.00562 | $0.00562 |
| `Cheapest nonstop flights JFK to SFO on Jan 15` | `parallel` `/promo/flight-search` | $0.00, no Confirm needed | $0.00 |
| `What is trending on GitHub today` | `crawl4ai` `/github/trending` | $0.00014 | $0.00014 |
| `Overview of the open source project supabase for a developer choosing a backend` | `crawl4ai` `/github/repo`<br>`hunterio` `/companies/find`<br>`tinyfish` `/free/search`<br>`defillama` `/pre-ipo/v1/raises` | $0.00014 + $0.0049 + $0.00 + $0.0006<br>one Confirm, total $0.00564 | $0.00564 |
| Follow-up `Email me this brief` | `agentmail` `/send-messages` | up to $0.001, own Confirm | $0.001 |
| `Find the top 3 trending GitHub repositories today, then look up the owner profile of each one` | script: `crawl4ai` `/github/trending` × 1, then `litescrape` `/github/user` × 3 | $0.00014 + 3 × $0.00015<br>one Confirm, up to $0.00059 | $0.00059 in four receipts |

The Supabase request is a different kind of question: an open source project, not a company. The agent planned four reads by itself (repository stats, company profile, news, funding), put them on one Confirm, and drew a `Detail` with stars, forks, funds raised and valuation.

The agent picks the tools for each request, and the Confirm always shows the real total before anything is charged. You stay in control of every cent.

### Verification status

Checked on Dec 21, 2026, at commit `af37b53`.

- **Fresh clone on macOS:** `npm ci`, `npm run typecheck`, `npm run lint`, `npm test` (694 tests in 41 files) and `npm run build` pass.
- **Live from the CLI:** the first four requests and the chained script in the table above ran against live Monid and the live model, with the tools and charges shown.
- **Live in Raycast 2.18.1:** the dossier with its one Confirm and its Receipts, the follow-up screen, the email follow-up with its own Confirm, the flight list, the Pin, the Root Search widget and the chained script with its capped Confirm and four receipts all ran in Raycast on a Mac. The screenshots and the video are from those runs.
- **Independent review:** a separate reviewer read every change. Every must-fix finding is fixed.

## Safety rules

- **Confirm before every charge or send.** Free reads run directly. Every paid run and every send needs approval on a screen that shows the price from Monid `inspect`: an exact price, or an "up to" price for tools billed per result.
- **Nothing hidden in a batch.** Each approved run is checked again against its approved price before it starts. A tool with a price type the extension cannot bound is refused, and the whole batch is refused with it.
- **Locked recipient.** Email goes only to the address in preferences. Core code fills the recipient; the model cannot set it.
- **Daily spend limit.** Set **Daily Spend Limit (USD)** in preferences. Blank means free calls only.
- **Bounded widget refreshes.** A paid pin needs one approval with the cost per refresh and per day, and has a 15-minute minimum interval.
- **Scripts are bounded by core code, not by the script.** A script can call only the tools on its Confirm, only as often as its Confirm says, and only read tools with an exact price. The script runs in a separate worker thread with a `node:vm` context and a time limit.
- **Truthful receipts.** A receipt shows only what Monid reports: `billing.reportedCost`, or the run record's `cost` when that field is absent. If Monid reports nothing, the receipt says so.

## Run it

**Requirements:** macOS with Raycast (v2.16+ for Root Search Widgets) and Node 22.8 or newer. All checks here ran on Node `26.3.0`.

```bash
npm ci
npm run dev
```

Set these extension preferences in Raycast:

- **Monid API Key**
- **AI Provider** *(all live runs used Anthropic `claude-sonnet-5-5`)*
- **Anthropic API Key**
- **Your Email** *(the only recipient for sends)*
- **Daily Spend Limit (USD)** *(blank means free calls only)*

## Check it without Raycast

The same agent and core run from Node. These commands read metadata and start no run.

```sh
export MONID_API_KEY=...
npm run cli -- discover "company funding rounds by domain"
npm run cli -- inspect hunterio /companies/find
npm run cli -- wallet
npm run cli -- receipts
```

`npm run cli -- ask "Company dossier for vercel.com"` runs the full agent. It prints every tool, its input and its price, then the total, and waits for a typed `yes` before any paid run. Set `ANTHROPIC_API_KEY` and `DAILY_SPEND_CAP_USD` first. The CLI keeps its own receipts and spend limit under `~/.config/raycast-do-anything/cli`.

Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` to repeat the checks.

## License

MIT
