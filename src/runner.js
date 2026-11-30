import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

export const N8N_IMAGE = 'docker.n8n.io/n8nio/n8n:2.49.9@sha256:ad0b4e4601b7bdc1bcf21aa19532001536e6db37410854a5bd8558351f08eeea';

const exec = promisify(execFile);
const script = [
  'cat > /tmp/scenario.json',
  'n8n import:workflow --input=/tmp/scenario.json >&2',
  'exec n8n execute --id=ScenarioWorkflow --rawOutput',
].join('\n');

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function readExecution(stdout) {
  for (const line of stdout.split('\n')) {
    const event = parseJson(line);
    const source = event?.metadata;
    // This n8n version logs the CLI result as JSON nested in an info record.
    const fromSuccess = source?.file === 'base-command.js' && source.function === 'log';
    const fromFailure = source?.file === 'execute.js' && source.function === 'run';
    if (fromSuccess || fromFailure) {
      const execution = parseJson(event.message);
      if (execution?.mode === 'cli' && execution.data?.resultData) return execution;
    }
  }
}

function diagnostic(stderr, stdout) {
  const messages = [];
  const errors = [];
  for (const line of (stderr + '\n' + stdout).split('\n')) {
    if (!line.trim()) continue;
    const record = parseJson(line);
    if (record?.level === 'error') errors.push(String(record.message).split('\n')[0]);
    else if (!record && !/^Run 'docker .*--help' for more information/i.test(line)) {
      messages.push(line.trim());
    }
  }
  return errors.filter(Boolean).at(-1) || messages.at(-1) || 'No diagnostic from Docker or n8n';
}

export function readResult(stdout, stderr, exitCode) {
  const execution = readExecution(stdout);
  const result = execution?.data.resultData;
  if (result?.error) {
    const node = result.error.node?.name ?? result.lastNodeExecuted ?? 'Workflow';
    throw new Error(`${node}: ${result.error.message ?? 'n8n execution failed'}`);
  }
  if (exitCode !== 0) {
    const detail = diagnostic(stderr, stdout).slice(0, 1000);
    throw new Error(`Docker/n8n exited ${exitCode}: ${detail}`);
  }
  if (!execution) throw new Error('Missing n8n CLI execution record');
  if (execution.status !== 'success' || execution.finished !== true) {
    throw new Error(`Workflow did not finish (status: ${execution.status ?? 'unknown'})`);
  }
  if (!result.runData || typeof result.runData !== 'object' || Array.isArray(result.runData)) {
    throw new Error('Missing per-node runData in n8n execution');
  }
  return result.runData;
}

export async function runWorkflow(workflow, { signal, timeoutSeconds = 180 } = {}) {
  signal?.throwIfAborted();
  const clientTimeout = timeoutSeconds * 1000 + 120_000; // Also allows time for an image pull.
  if (!Number.isSafeInteger(timeoutSeconds) || timeoutSeconds <= 0 || clientTimeout > 2_147_483_647) {
    throw new Error('timeoutSeconds must be a positive integer within the Node.js timer range');
  }
  const input = JSON.stringify({ ...workflow, id: 'ScenarioWorkflow', active: false });
  const container = `n8n-scenarios-${randomUUID()}`;
  const args = [
    'run', '--rm', '--init', '-i', '--name', container, '--network', 'none',
    '--label', `n8n-scenarios.owner-pid=${process.pid}`,
    '--env', 'N8N_DIAGNOSTICS_ENABLED=false', '--env', 'N8N_LOG_FORMAT=json',
    '--entrypoint', 'timeout', N8N_IMAGE,
    '-k', '5', String(timeoutSeconds), 'sh', '-ec', script,
  ];
  const run = exec('docker', args, {
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
    timeout: clientTimeout,
    killSignal: 'SIGKILL', // Stop the client even when it is proxying signals to n8n.
  });
  const interrupt = () => run.child.kill('SIGKILL');
  signal?.addEventListener('abort', interrupt, { once: true });
  // A failed pull or unavailable daemon may close the pipe before reading input.
  run.child.stdin.on('error', () => {});
  run.child.stdin.end(input);
  let output;
  try {
    output = await run;
  } catch (err) {
    if (err.code === 'ENOENT') throw new Error('Docker CLI not found on PATH');
    if (signal?.aborted || err.killed || err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      // Killing the Docker client alone can leave the container running.
      await exec('docker', ['rm', '-f', container], { timeout: 10_000, windowsHide: true })
        .catch(() => {}); // --rm also removes it when the in-container deadline expires.
      signal?.throwIfAborted();
      throw new Error(err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER'
        ? 'Docker output exceeded 32 MiB'
        : 'Timed out waiting for Docker');
    }
    if (typeof err.code !== 'number') throw err;
    if (err.code === 143 || err.code === 137) {
      throw new Error(`n8n container terminated (exit ${err.code}, deadline ${timeoutSeconds}s)`);
    }
    return readResult(err.stdout, err.stderr, err.code);
  } finally {
    signal?.removeEventListener('abort', interrupt);
  }
  signal?.throwIfAborted();
  return readResult(output.stdout, output.stderr, 0);
}
