//
// The root `bp-*-graph.json` files are the delegation contracts AGENTS.md tells every agent to use.
// They are source code, not documentation: `agent_team start { graphFile }` parses them, and a file
// that does not satisfy the tool's schema launches nothing.
//
// Why this guard exists. On 2026-12-02 AGENTS.md was amended to mandate "read-only `agent_team`
// graphs (`bp-plan-graph.json` and `bp-review-graph.json`) ARE enabled and MUST be used". Neither
// claim held. `bp-plan-graph.json` did not exist, and both files on disk were rejected by the tool:
//
//   graph-file-schema-invalid: schema is false            (path: /authority/allowFilesystemWrite)
//   graph-file-schema-invalid: schema is false            (path: /authority/allowShell)
//   graph-file-schema-invalid: must not have additional properties (path: /authority)
//   graph-file-schema-invalid: must match pattern "^[a-z][a-z0-9-]{0,62}$"            (step ids)
//   graph-file-schema-invalid: must match pattern "^(package|user|project):..."       (agent refs)
//   graph-file-schema-invalid: must not have additional properties (path: /steps/1)   (dependsOn)
//
// Eight errors, and every one of them is invisible to `npm test`, `lint`, `typecheck` and CI, because
// nothing ever asked the tool to load the file. This is the same failure this repo keeps fixing in
// its other gates — a control that cannot see that it never ran (see specs/bugs/BUG-2026-11-29T23-05-00Z).
//
// The patterns below are copied from the `agent_team` tool declaration rather than invented, so this
// test fails when the contract drifts, not when it is merely unread.
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const REPO = path.resolve(import.meta.dirname, '..');

const STEP_ID = /^[a-z][a-z0-9-]{0,62}$/;
const AGENT_REF = /^(package|user|project):[a-z][a-z0-9-]{0,62}$/;
const AUTHORITY_KEYS = ['allowFilesystemRead', 'allowShellTools', 'allowMutationTools', 'allowExtensionCode'];
const GRAPH_KEYS = ['objective', 'library', 'authority', 'steps', 'limits'];
const STEP_KEYS = ['id', 'agent', 'task', 'needs', 'after', 'cwd', 'outputLimit'];
const AGENT_KEYS = ['system', 'ref', 'tools', 'extensionTools', 'model', 'thinking'];
const READ_ONLY_TOOLS = ['read', 'grep', 'find', 'ls'];

/** Placeholder the parent must substitute before `start`; see the review-scope contract below. */
const SCOPE_PLACEHOLDER = '{{CHANGED_FILES}}';

interface Graph {
  objective?: unknown;
  library?: { sources?: unknown };
  authority?: Record<string, unknown>;
  steps?: Array<Record<string, unknown>>;
  limits?: Record<string, unknown>;
}

function graphFiles(): string[] {
  return readdirSync(REPO)
    .filter((f) => /^bp-.*-graph\.json$/.test(f))
    .sort();
}

/** Which graph files AGENTS.md tells agents to use, in the order it names them. */
function citedGraphFiles(): string[] {
  const agents = readFileSync(path.join(REPO, 'AGENTS.md'), 'utf-8');
  return [...new Set(agents.match(/bp-[a-z0-9-]+-graph\.json/g) ?? [])].sort();
}

function loadGraph(file: string): Graph {
  const abs = path.join(REPO, file);
  // `graphFile` rejects symlinks, so a symlink here would be a contract violation, not a shortcut.
  assert.ok(lstatSync(abs).isFile(), `${file}: must be a regular file, not a symlink or directory`);
  try {
    return JSON.parse(readFileSync(abs, 'utf-8')) as Graph;
  } catch (err) {
    assert.fail(`${file}: must parse as JSON (${(err as Error).message.split('\n')[0]})`);
  }
}

/** Reads the `name`/`tools` keys out of an agent file's frontmatter without a YAML dependency. */
function agentFrontmatter(ref: string): { name: string; tools: string[] } | null {
  const name = ref.split(':')[1];
  const abs = path.join(REPO, '.pi', 'agents', `${name}.md`);
  if (!existsSync(abs)) return null;
  const match = readFileSync(abs, 'utf-8').match(/^---\n([\s\S]*?)\n---/);
  assert.ok(match, `.pi/agents/${name}.md: must open with a --- frontmatter block`);
  const fields = new Map<string, string>();
  for (const line of match[1].split('\n')) {
    const kv = line.match(/^([a-zA-Z]+):\s*(.*)$/);
    if (kv) fields.set(kv[1], kv[2].trim());
  }
  return {
    name: fields.get('name') ?? '',
    tools: (fields.get('tools') ?? '').split(',').map((t) => t.trim()).filter(Boolean),
  };
}

function deps(step: Record<string, unknown>, key: string): string[] {
  const v = step[key];
  return Array.isArray(v) ? (v as unknown[]).map(String) : [];
}

test('the graphs AGENTS.md mandates are the graphs on disk', () => {
  const cited = citedGraphFiles();
  assert.ok(cited.length >= 1, 'AGENTS.md must name at least one bp-*-graph.json; the mandate was found empty');
  // Each cited name first: "found fewer files than cited" is true but vaguer than naming the file
  // the mandate told agents to open, and a diagnosis you have to reconstruct is not a diagnosis.
  for (const file of cited) {
    assert.ok(existsSync(path.join(REPO, file)), `AGENTS.md mandates ${file}, which does not exist — the mandate is unfollowable`);
  }
  assert.ok(
    graphFiles().length >= cited.length,
    `AGENTS.md cites ${cited.join(', ')} but the repo carries ${graphFiles().join(', ') || 'no graphs'}`,
  );
});

test('every graph file satisfies the agent_team graph schema', () => {
  const files = graphFiles();
  assert.ok(files.length >= 2, `expected the read-only plan and review graphs, found ${files.join(', ') || 'none'}`);

  for (const file of files) {
    const graph = loadGraph(file);
    const errors: string[] = [];

    for (const key of Object.keys(graph)) {
      if (!GRAPH_KEYS.includes(key)) errors.push(`unknown top-level key "${key}" (control fields belong to start, not the graph)`);
    }
    if (typeof graph.objective !== 'string' || graph.objective.trim() === '') errors.push('objective must be a non-empty string');

    const authority = graph.authority ?? {};
    for (const key of Object.keys(authority)) {
      if (!AUTHORITY_KEYS.includes(key)) errors.push(`authority has no key "${key}" — valid: ${AUTHORITY_KEYS.join(', ')}`);
    }
    if (authority.allowFilesystemRead !== true) errors.push('authority.allowFilesystemRead must be true (mandatory read/discovery is denied otherwise)');
    // AGENTS.md: children cannot mutate files or run bash here. A graph that grants the capability
    // the harness denies would fail at request time, not at start, so the grant itself is the defect.
    if (authority.allowShellTools === true) errors.push('authority.allowShellTools must stay unset — detached children are denied bash under this harness');
    if (authority.allowMutationTools === true) errors.push('authority.allowMutationTools must stay unset — detached children are denied edit/write under this harness');

    const sources = (graph.library?.sources as string[] | undefined) ?? [];
    const steps = Array.isArray(graph.steps) ? graph.steps : [];
    if (steps.length === 0) errors.push('steps must be a non-empty array');

    const ids = steps.map((s) => String(s.id));
    if (new Set(ids).size !== ids.length) errors.push(`step ids must be unique, got ${ids.join(', ')}`);

    for (const [i, step] of steps.entries()) {
      const at = `steps[${i}]${step.id ? ` ("${step.id}")` : ''}`;
      for (const key of Object.keys(step)) {
        if (!STEP_KEYS.includes(key)) errors.push(`${at} has no key "${key}" — dependencies are "needs"/"after", not "dependsOn"`);
      }
      if (typeof step.id !== 'string' || !STEP_ID.test(step.id)) errors.push(`${at}: id must match ${STEP_ID}`);
      if (typeof step.task !== 'string' || step.task.trim() === '') errors.push(`${at}: task must be a non-empty string`);

      const agent = (step.agent ?? {}) as Record<string, unknown>;
      for (const key of Object.keys(agent)) {
        if (!AGENT_KEYS.includes(key)) errors.push(`${at}: agent has no key "${key}"`);
      }
      const hasRef = typeof agent.ref === 'string';
      const hasSystem = typeof agent.system === 'string';
      if (hasRef === hasSystem) errors.push(`${at}: agent must set exactly one of ref or system`);
      if (hasRef && !AGENT_REF.test(agent.ref as string)) errors.push(`${at}: ref "${agent.ref}" must match ${AGENT_REF} — "workspace:" is not a source`);
      // A task that orders the child to run a command it has no tool for is a guaranteed child
      // failure, and the parent only learns at the end of the run.
      if (authority.allowShellTools !== true && typeof step.task === 'string') {
        const cmd = step.task.match(/`(git|npm|npx|bash|node|python3)\s[^`]*`/);
        if (cmd) errors.push(`${at}: task asks the child to run "${cmd[0]}" but authority grants no shell`);
      }

      for (const key of ['needs', 'after']) {
        for (const dep of deps(step, key)) {
          if (!ids.includes(dep)) errors.push(`${at}: ${key} references unknown step "${dep}"`);
          if (dep === step.id) errors.push(`${at}: ${key} references itself`);
        }
      }
      if (hasRef && (agent.ref as string).startsWith('project:')) {
        if (!sources.includes('project')) errors.push(`${at}: project refs need library.sources to include "project"`);
        const fm = agentFrontmatter(agent.ref as string);
        if (!fm) errors.push(`${at}: ref "${agent.ref}" has no .pi/agents file — the catalog would not resolve it`);
        else {
          if (fm.name !== (agent.ref as string).split(':')[1]) errors.push(`${at}: .pi/agents frontmatter name "${fm.name}" does not match the file`);
          const beyond = fm.tools.filter((t) => !READ_ONLY_TOOLS.includes(t));
          if (beyond.length > 0) errors.push(`${at}: agent "${agent.ref}" declares tools the graph authority denies: ${beyond.join(', ')}`);
        }
      }
    }

    // Acyclic: a cycle would hang planning on a graph that reads as perfectly ordinary JSON.
    const edges = new Map(steps.map((s) => [String(s.id), [...deps(s, 'needs'), ...deps(s, 'after')]]));
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (id: string, trail: string[]): void => {
      if (state.get(id) === 'done') return;
      if (state.get(id) === 'visiting') {
        errors.push(`dependency cycle: ${[...trail, id].join(' -> ')}`);
        return;
      }
      state.set(id, 'visiting');
      for (const dep of edges.get(id) ?? []) visit(dep, [...trail, id]);
      state.set(id, 'done');
    };
    for (const id of ids) visit(id, []);

    const limits = graph.limits ?? {};
    for (const key of Object.keys(limits)) {
      if (!['concurrency', 'timeoutSecondsPerStep'].includes(key)) errors.push(`limits has no key "${key}"`);
    }
    const conc = limits.concurrency as number | undefined;
    if (conc !== undefined && !(Number.isInteger(conc) && conc >= 1 && conc <= 10)) errors.push('limits.concurrency must be an integer 1..10');

    assert.deepEqual(errors, [], `${file} is not a loadable agent_team graph`);
  }
});

test('the review graph declares how it gets a review scope it cannot compute', () => {
  // Children here have no shell, so no step can ask `git diff --name-only` for the changed set.
  // The contract is a placeholder the parent substitutes before start; without it a reviewer would
  // silently audit whatever it guessed, which reads exactly like a review that passed.
  const graph = loadGraph('bp-review-graph.json');
  const steps = graph.steps ?? [];
  assert.ok(Array.isArray(steps) && steps.length >= 1, 'bp-review-graph.json must declare at least one review lane');
  for (const step of steps) {
    const task = String(step.task ?? '');
    assert.ok(
      task.includes(SCOPE_PLACEHOLDER),
      `bp-review-graph.json step "${step.id}" must contain ${SCOPE_PLACEHOLDER} so the parent supplies the files — an unscoped review is not a review`,
    );
  }
});

test('the planning graph reaches a verdict lane and reads scope from specs/state.yaml', () => {
  const graph = loadGraph('bp-plan-graph.json');
  const steps = graph.steps ?? [];
  assert.ok(Array.isArray(steps) && steps.length >= 2, 'bp-plan-graph.json must plan and then critique the plan');
  const critic = (steps as Array<Record<string, unknown>>).find((s) => String((s.agent as Record<string, unknown>)?.ref ?? '').includes('critic'));
  assert.ok(critic, 'bp-plan-graph.json must carry a critique step');
  assert.ok(deps(critic ?? {}, 'needs').length > 0, 'the critique step must depend on the plan it critiques');
  const planner = (steps as Array<Record<string, unknown>>).find((s) => !deps(s, 'needs').length);
  assert.ok(
    String(planner?.task ?? '').includes('specs/state.yaml'),
    'the entry step must read specs/state.yaml, the session cockpit named by AGENTS.md',
  );
});
