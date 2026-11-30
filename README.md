# n8n-scenarios

[![CI](https://github.com/kirgafan/n8n-scenarios/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/kirgafan/n8n-scenarios/actions/workflows/ci.yml)

Run several test cases against one exported n8n workflow. Give each case its own trigger data, mock a service by its node name, and check the route and output. The included demo tests what an inbound-message router does when its classifier finds a hot lead, returns nothing, or fails.

## Run the demo

You'll need Node.js 20 or later and a running Docker engine with Linux containers. The CLI has no npm dependencies. Docker pulls the pinned n8n 2.49.9 image on first use.

```sh
git clone https://github.com/kirgafan/n8n-scenarios.git
cd n8n-scenarios
node bin/n8n-scenarios.js run workflows/02-process-message.scenarios.json
```

```text
PASS  hot lead gets a reply draft
PASS  classifier returns zero items
PASS  classifier reports HTTP 429
PASS  classifier returns invalid JSON
4 passed, 0 failed
```

The demo runs the `Process message` workflow from n8n-inbound-router with seven service mocks and fixture IDs for the spreadsheet and Telegram chat. The router still parses the classification, decides whether to draft a reply, and builds the CRM row. An empty classifier result stops that branch. A 429 or malformed JSON sends the message to manual review. [Demo scenarios](workflows/02-process-message.scenarios.json) · [Upstream workflow](https://github.com/kirgafan/n8n-inbound-router/blob/6cc453cdd72848563cf50d10976c204fa7a5d7b1/workflows/02-process-message.json)

## Test your workflow

Export one workflow as JSON. The CLI accepts either a workflow object or an array containing one workflow. To use the `n8n-scenarios` command, run `npm link` from the checkout. You can also invoke the script directly as in the demo.

```sh
n8n-scenarios init workflows/my-router.json
```

`init` creates `workflows/my-router.scenarios.json` beside the export. The draft includes a trigger fixture, an assertion, and placeholder responses for eligible HTTP Request nodes, nodes with configured credentials, and AI agents or chains that consume providers. Replace the empty objects with representative data and add any other service mocks by name. Running `init` again leaves the existing file intact.

Use the exact node names from the editor. The `workflow` path is relative to the scenarios file. For example, this case checks that malformed classifier output takes the fallback route and skips the reply.

```json
{
  "workflow": "my-router.json",
  "scenarios": [{
    "name": "classifier returns invalid JSON",
    "trigger": [{ "json": { "from": "a@example.test", "text": "Hallo" } }],
    "mocks": { "Classify with LLM": [{ "json": { "raw": "not json" } }] },
    "expect": {
      "ran": ["Parse classification", "Fallback route"],
      "notRan": ["Send reply"],
      "output": {
        "Fallback route": { "count": 1, "fields": { "json.category": "unknown" } }
      }
    }
  }]
}
```

Add more entries to `scenarios` to run them together. To rerun just one, pass its exact name.

```sh
n8n-scenarios run workflows/my-router.scenarios.json
n8n-scenarios run workflows/my-router.scenarios.json --scenario "classifier returns invalid JSON"
```

| Expectation | What it checks |
| --- | --- |
| `ran` / `notRan` | Whether n8n recorded a run for each named node. A node that returned zero items still ran. Unknown names fail validation. |
| `output.count` | The node ran, and the total item count across all its runs and main output ports matches. Use `0` to assert an empty result. |
| `output.fields` | Every emitted item has the expected values and JSON types. A missing field fails even if the expected value is `null`. A field check also fails on zero items. |

Each case needs at least one expectation. Field paths use dots, as in `json.contact.name` or `json.tags.0`. To check a key that contains a literal dot, compare its parent object.

## Read the report

If the hot-lead test expects `json.hot` to be `false`, the terminal identifies the first item in the CRM node's combined output by its zero-based index.

```text
FAIL  hot lead gets a reply draft
  output.fields · Prepare CRM row [item 0] json.hot - expected false, actual true
```

The terminal prints each result as it finishes and shows progress when run interactively. The suite continues after a failed case. It exits 0 when all cases pass and 1 on failure. Ctrl+C stops the run, reports completed cases, and exits 130.

```sh
n8n-scenarios run workflows/my-router.scenarios.json --format json
n8n-scenarios run workflows/my-router.scenarios.json --format github
```

JSON mode writes one report to stdout, including expected and actual values for assertion failures and an `error` message for setup or execution failures. GitHub mode prints results as they arrive and adds a file annotation for each failure.

## How fixtures run

Each case starts a disposable, network-isolated container with an empty n8n database. The CLI imports a copy of the workflow. A Manual Trigger feeds a Code node with the original trigger's name. Each mock is also a Code node with the original name, so expressions such as `$('Parse classification').first()` still resolve. For `.item` references, n8n's usual item-linking rules apply when a fixture changes the number or order of items.

- Use one enabled trigger. The CLI recognizes types ending in `Trigger` and built-in entry nodes such as Webhook and Cron.
- Each fixture returns an array of items with a `json` object. `[]` returns zero items. Mocks support the first main input and output. Leave branching nodes such as IF and Switch in the workflow to test their connected branches. Omit disabled nodes from `mocks` to keep their bypass behavior.
- For `ai_*` connections, mock each enabled agent or chain that consumes the model, tool or memory. Its providers are removed from the test copy. A chat trigger that shares memory with the agent gets its data from `trigger`.
- Supply the response a downstream node would see. The demo's 429 fixture returns an error item on the normal output, as configured on its HTTP Request node. It tests the router's response handling. Retries and error-port execution need a transport-level test.
- Run trusted, self-contained workflows. Mock branches that require credentials, another workflow, or network access. A workflow that enters a waiting state fails the case. Import and execution share a three-minute container timeout. The runner captures up to 32 MiB per Docker output stream.

The design notes document the engine checks and compare this approach with n8n-check and FlowProof. [Design notes](DESIGN.md)

## Contributing and security

Run `npm test` for the Docker-free tests. CI also runs the demo and checks that a deliberately wrong assertion exits 1. Run that check locally with `node scripts/check-failure.js`. [CI workflow](.github/workflows/ci.yml)

For a bug report, include a small workflow and a scenario that reproduces it with synthetic data. The contribution guide lists the test commands to run for a pull request. [Contributing](CONTRIBUTING.md)

Report suspected vulnerabilities privately through GitHub. [Security policy](SECURITY.md) · [Report a vulnerability](https://github.com/kirgafan/n8n-scenarios/security/advisories/new)

## License

The CLI is MIT licensed. The demo workflow retains the MIT notice from the n8n-inbound-router contributors. [Project license](LICENSE) · [Demo workflow license](workflows/LICENSE-inbound-router)
