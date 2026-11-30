# Contributing to n8n-scenarios

## Report a bug

If the runner takes the wrong branch, a small workflow export and one failing scenario usually give us enough to investigate. Keep the node names and connections that affect the failure. Replace service calls with fixture items. Use made-up addresses, IDs and message text, and remove credentials, authorization headers and pinned customer data before sharing the files.

Include the command you ran and the part of the report that surprised you. For a feature request, an example of the scenario you'd like to write helps us understand the change.

## Work on a change

Use Node.js 20 or newer. Run the unit tests from the root of your checkout.

```sh
npm test
```

The default suite runs without Docker. For example, if you're changing how mocks preserve connections, you can run just the transformer tests with `node --test test/transform.test.js`.

For changes that affect workflow execution, start Docker with Linux containers and run the integration tests. The first run downloads the pinned n8n image.

```sh
N8N_SCENARIOS_DOCKER_TEST=1 node --test test/runner.test.js test/transform-live.test.js
```

In PowerShell, set `$env:N8N_SCENARIOS_DOCKER_TEST = '1'` before the same `node --test` command. To return to unit tests in that shell, run `Remove-Item Env:N8N_SCENARIOS_DOCKER_TEST`.

To try the CLI itself, run the demo and the report check.

```sh
npm run demo
node scripts/check-failure.js
```

The demo exercises the inbound router. The report check changes an expectation in a temporary copy and succeeds when the CLI reports the mismatch and exits with code 1.

## Send a pull request

Describe the behavior someone using the CLI will see and list the checks you ran. For a bug fix, include the case that used to fail. If you change a flag or the scenario format, update the relevant example in the [README](README.md).
