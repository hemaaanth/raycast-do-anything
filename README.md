# raycast-do-anything
Do Anything: a Raycast extension that turns any request into the right native screen, with real Monid tools and live Root Search widgets. Built with OpenUI Lang.

## Development

Use Node 22.22.2 or newer and run `npm ci`. Start Raycast development on macOS with `npm run dev`.
The extension reads **Monid API Key** from Raycast preferences. Leave it empty for Replay.
For local development you can instead add a line named `MONID_API_KEY=...` to
`~/.config/raycast-do-anything/env`. Restrict this file to your account with
`chmod 600 ~/.config/raycast-do-anything/env`. The extension reads only that variable.
Set **Daily Spend Limit (USD)** to enable paid calls. A blank limit permits only free calls.

### Verify with Node

The CLI uses the shell variable `MONID_API_KEY`. It keeps its own receipts and cache under
`~/.config/raycast-do-anything/cli`. The CLI and Raycast have separate spending limits.
These commands discover tools and read metadata without starting a run.

```sh
npm run cli -- discover "daily weather forecast"
npm run cli -- inspect crawl4ai /open-meteo/forecast
npm run cli -- wallet
npm run cli -- receipts
```

To authorize one run, use a price from a fresh inspect response. Pass amounts in USD with
up to six decimal places. The CLI shows the input and price and waits for a typed `yes`.

```sh
npm run cli -- run crawl4ai /open-meteo/forecast \
  --input '{"body":{"place":"London","days":2}}' --max-cost "$APPROVED_USD"
```

- Set `DAILY_SPEND_CAP_USD` to share a daily allowance across CLI runs. It defaults to the current
  `--max-cost`. Days start at midnight UTC. Set `OWNER_EMAIL` or `OWNER_PHONE` for sends.
- For per-result tools, pass `--max-results` and use unit price times that count as
  `--max-cost`. Use one result for a single owner email. Monid checks the estimate.
  [Actual usage can cost more](https://monid.ai/docs/api-reference/runs/start-an-endpoint-run.md).
  Pins only refresh at an approved fixed price.
- After a connection failure, retry with the printed `--idempotency-key` and identical input
  on the same UTC day. A new key can create a second charge. Check Monid before trying again.
  Unknown charges hold their full reservation for the day. Receipt totals include reported charges only.
- Run `npm run typecheck`, `npm run lint`, `npm test` and `npm run build` locally.
  The tests use captured response fixtures and injected fetch functions.

Receipts use Monid’s `billing.reportedCost` in millionths of USD. When that field
is absent or null, the [run record](https://monid.ai/docs/api-reference/runs/get-a-run.md)
can still supply `cost` in USD. The receipt records the source in `costSource`.
If neither field reports a charge, the receipt says “not reported”.
Wallet balances can take a few seconds to reflect a finished run.
