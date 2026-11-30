#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { render, renderScenario, renderSummary, singleLine } from '../src/report.js';
import { initSuite, runSuite } from '../src/suite.js';

const usage = `Test an exported n8n workflow with named fixtures and assertions.

Usage
  n8n-scenarios init <workflow.json>
  n8n-scenarios run <workflow.scenarios.json> [--scenario <name>] [--format <format>]

init creates a draft beside the export. Edit its fixtures and expected results before running.
run executes all cases in Docker. Use --scenario to rerun one case by its exact name.

  -f, --format    terminal (default), json, or github
  -s, --scenario  Select one named case
  -h, --help      Show this help
  -v, --version   Print the CLI version`;

async function run(path, values, argumentCount) {
  const format = values.format ?? 'terminal';
  if (!['terminal', 'json', 'github'].includes(format)) throw new Error(`Unknown format "${format}". Choose terminal, json, or github.`);
  const controller = new AbortController();
  function interrupt(name) {
    if (controller.signal.aborted) return;
    controller.abort(new Error(`Run interrupted (${name})`));
    process.exitCode = name === 'SIGINT' ? 130 : 143;
  }
  const onInterrupt = () => interrupt('SIGINT');
  const onTerminate = () => interrupt('SIGTERM');
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  let report;
  try {
    if (argumentCount !== 2) throw new Error('run expects one scenarios file. See n8n-scenarios --help.');
    const interactive = format === 'terminal' && process.stderr.isTTY;
    report = await runSuite(path, undefined, {
      signal: controller.signal,
      scenarioName: values.scenario,
      onStart: interactive ? (name, index, total) => console.error(`Running ${index}/${total}  ${singleLine(name)}`) : undefined,
      onResult: format === 'json' ? undefined : result => console.log(renderScenario(result, format, path)),
    });
  } catch (error) {
    report = { passed: 0, failed: 0, scenarios: [], error: error.message };
  } finally {
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
  }
  console.log(format === 'json' ? render(report, format, path) : renderSummary(report, format, path));
  if (!controller.signal.aborted && (report.failed || report.error)) process.exitCode = 1;
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: 'string', short: 'f' }, scenario: { type: 'string', short: 's' },
      help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'v' },
    },
  });
  if (values.help || process.argv.length === 2) {
    console.log(usage);
    return;
  }
  if (values.version) {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    console.log(pkg.version);
    return;
  }
  const [command, path] = positionals;
  if (command === 'run') return run(path, values, positionals.length);
  if (command !== 'init') throw new Error(`Unknown command ${JSON.stringify(command ?? '')}. See n8n-scenarios --help.`);
  if (positionals.length !== 2) throw new Error('init expects one workflow export. See n8n-scenarios --help.');
  if (values.format !== undefined || values.scenario !== undefined) throw new Error('--format and --scenario apply to run');
  console.log(`Created ${await initSuite(path)}\nEdit the trigger, mock responses, and expectations before running this suite.`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
