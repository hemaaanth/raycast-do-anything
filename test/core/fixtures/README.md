The d2, i, r0 and wallet files are free API captures from 2026-12-20, copied from the coordinator's
`fixtures/monid-live-shapes` branch. The workspace ID is redacted.

- d2 – POST /v1/discover/endpoints with q and limit
- i – POST /v1/inspect with provider and endpoint
- r0 – POST /v1/run with maxCost 0
- wallet – GET /v1/wallet/balance

Tests vary fields on those captures for failure paths and asynchronous runs
using the [run schema](https://monid.ai/docs/api-reference/runs/start-an-endpoint-run.md)
and [poll schema](https://monid.ai/docs/api-reference/runs/get-a-run.md).
The published @monid-ai/cli 0.2.0 still uses /v1/discover with results.
Here we use the [current route](https://monid.ai/docs/api-reference/discover/semantic-endpoint-search-ranked-cards.md)
with items. Inspect wraps separate input schemas for body, queryParams and pathParams.

`get-weather-charge.json` contains only the billing fields observed by the
coordinator in a live GET /v1/runs/{runId} for the weather endpoint on
2026-12-20. This paid check ran on the owner's Mac. The polling test uses
those fields with the captured run envelope to simulate the asynchronous path.

The lost-response tests simulate paged run history using the recorded AgentMail
run as a template. The `items` and `cursor` fields come from `listRuns` and
`formatRunsList` in `@monid-ai/cli@0.2.0`. The Monid [list runs documentation](https://monid.ai/docs/api-reference/runs/list-runs.md)
describes newest-first ordering and exact tag filtering. No live history was fetched.

`tagged-runs.json` models the fields the coordinator verified on 2026-12-20
with `GET /v1/runs?tag=raycast-do-anything&limit=2`. It uses a fixture ID,
timestamps from the free list run and the confirmed inbox price and charge.
Summaries have no idempotency key or output. Fetch the run by ID for output.
