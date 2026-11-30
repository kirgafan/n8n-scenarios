# Design notes

## What already exists

A workflow export can carry development data pinned to individual nodes. Editing those pins is convenient in the editor. For CI, we want several named sets of inputs, substitutes and expectations that can live beside a single export. [n8n data pinning](https://docs.n8n.io/data/data-pinning/)

* **n8n-check** runs cases against the real engine in Docker and GitHub Actions. Its case format supports selecting input boundaries by node name, mocking HTTP responses, checking outbound requests and asserting on output rows. It produces JSON and JUnit reports. Those request checks are valuable when the integration contract itself is under test. [n8n-check README](https://github.com/blucca/n8n-check/blob/main/README.md)
* **FlowProof** documents a compiler that swaps impure nodes for fixture emitters, a runner that reports which nodes executed, and coverage suites generated from IF and Switch conditions. Its v0.2 README describes a local n8n CLI with import followed by execute. Generated branch coverage answers a different question from a team's explicit expectations for a malformed model response. [FlowProof README](https://github.com/malharlakdawala/flowproof/blob/main/README.md)

This CLI groups hand-authored scenarios in one JSON file. Each scenario specifies the output of any mocked service node by display name. Assertions express the business result and can check that a side-effect node was skipped. A failed field assertion includes the node, item, path and both values.

## Execution spike

The router project pins n8n 2.49.9. The server CLI documents importing an export and starting a saved workflow by ID. In this image, `execute --help` advertises `--id` and `--rawOutput`. [n8n Server CLI](https://docs.n8n.io/hosting/cli-commands/) · [2.49.9 release](https://github.com/n8n-io/n8n/releases/tag/n8n%402.49.9)

In a fresh, offline Linux container we streamed a Manual Trigger → Code workflow to a temporary file, imported it, then executed its ID with `--rawOutput`. The result reported `mode: "cli"`, `status: "success"` and `finished: true`. The Code node emitted 17 despite a conflicting pinned value of 99. We read 17 from `data.resultData.runData.Fixture[0].data.main[0][0].json.value`. A second workflow threw in Code and the command exited 1 with that error. Raw mode still printed startup messages. Lowering the log level to error also suppressed the success payload. The runner must extract a complete execution record and verify completion. The legacy file flag is rejected by this version. [Pinned CLI source](https://github.com/n8n-io/n8n/blob/n8n%402.49.9/packages/cli/src/commands/execute.ts)

JSON log format gives one event per line. The CLI emits its successful execution as JSON inside the log event's message. On failure, a separate event includes the execution and node error. The runner reads those events and discards startup noise. A ten-minute Wait probe returned exit 0 with status `waiting`, so a pass requires both `finished === true` and `status === "success"`. The container receives the export through stdin, imports a private temporary file, and executes the same fixed workflow ID in its fresh database. The runner pins both image tag and digest. [Runner](src/runner.js) · [Repeatable contract tests](test/runner.test.js)

To repeat the successful run and the thrown-error probe, run the contract tests against Docker.

```sh
N8N_SCENARIOS_DOCKER_TEST=1 node --test test/runner.test.js
```

In PowerShell, set `$env:N8N_SCENARIOS_DOCKER_TEST = '1'` before running `node --test test/runner.test.js`.

## Decisions

1. Transform a fresh copy for each scenario. Put a uniquely named Manual Trigger before a fixture Code node bearing the original trigger's name. Replace mocked nodes in place. Keep the existing connections and name-based expressions. Drop saved pin data and workflow static state.
2. Support a single enabled entry trigger. A replacement emits one main output. Reject a mock that would need another output or input port. For AI connections, mock each enabled consuming agent or chain and remove its attached providers from the execution copy. The trigger fixture also replaces a chat trigger that shares memory with an agent. Disabled consumers keep their normal bypass behavior.
3. Import and run each copy in a disposable Docker container with networking disabled. Start with an empty n8n database. The suite must supply fixtures for its service dependencies. Use trusted workflow code and synthetic test data.
4. Evaluate assertions after a successful execution. Use the node's task records to distinguish skipped nodes from nodes that emitted zero items. Count items across all runs and main output ports. Compare named fields on **every** emitted item. A field check on zero items fails. A missing node in an assertion is a configuration error, including for `notRan`.
5. Run scenarios sequentially and record failures independently. Selecting one case by name applies the same execution and assertion logic. Terminal and GitHub formats stream completed cases. JSON emits the complete report at the end. Exit 1 for any failed scenario or invalid input. On interruption, stop scheduling cases, clean up the active container and preserve completed results. The unit suite runs with Docker stopped. CI also exercises the pinned engine and the real router demo.

## Repository history

The first public import on November 30, 2026 groups the local project into commits by feature. The October and November commit dates were assigned during that import.
