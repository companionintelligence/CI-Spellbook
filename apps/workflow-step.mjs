// Reads one step out of a workflow, so that a test can run the script the runner runs. It knows only
// the layout these workflows use: jobs indented two spaces, steps six, and `run:` on one line or as
// a `|` or `>-` block.
import { readFile } from 'node:fs/promises';

export async function workflowStep(workflow, job, name) {
  const url = new URL(`../.github/workflows/${workflow}`, import.meta.url);
  const text = (await readFile(url, 'utf8')).replace(/\r\n/g, '\n');
  const body = text.split(`\n  ${job}:\n`)[1]?.split(/\n  [\w-]+:\n/)[0];
  const step = body?.split(/\n      - /).find((part) => part.startsWith(`name: ${name}\n`));
  if (!step) throw new Error(`${workflow} has no step "${name}" in job ${job}`);

  const lines = step.split('\n');
  const block = (key) => {
    const at = lines.findIndex((line) => line.startsWith(`        ${key}:`));
    if (at < 0) return null;
    const inline = lines[at].slice(`        ${key}:`.length).trim();
    const rest = lines.slice(at + 1);
    const end = rest.findIndex((line) => line && !line.startsWith('          '));
    return { inline, lines: rest.slice(0, end < 0 ? rest.length : end).map((line) => line.slice(10)) };
  };

  const run = block('run');
  const env = block('env');
  return {
    if: block('if')?.inline,
    env: Object.fromEntries((env?.lines ?? []).filter(Boolean).map((line) => line.split(/: (.*)/s).slice(0, 2))),
    run: !run ? undefined : run.inline === '|' ? run.lines.join('\n') : run.inline === '>-' ? run.lines.join(' ').trim() : run.inline,
    // Where the step stands in its job, to compare the order of two steps.
    at: body.indexOf(step),
  };
}
