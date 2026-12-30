import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-agent-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const {
  AgentRunner,
  buildAgentSystemPrompt,
  createAgentRun,
  deleteAgentRun,
  executeAgentRun,
  getAgentRun,
  listAgentRuns,
  recoverInterruptedAgentRuns,
  resolveAgentApproval,
  saveAgentRun
} = await import('./agent.js');
type AgentRun = import('./agent.js').AgentRun;
type AgentLoopOptions = import('./agent.js').AgentLoopOptions;
type UnifiedTool = import('./tools.js').UnifiedTool;

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

function tool(
  name: string,
  execute: (args: Record<string, unknown>) => Promise<string>,
  requireConfirm = false
): UnifiedTool {
  return {
    name,
    displayName: name,
    description: `Test tool ${name}`,
    inputSchema: { type: 'object', properties: {} },
    source: 'builtin',
    requireConfirm,
    execute
  };
}

function call(name: string, args: Record<string, unknown> = {}): string {
  return `<tool_call>${JSON.stringify({ name, arguments: args })}</tool_call>`;
}

describe('agent loop', () => {
  it('chains multiple model/tool steps and records the trace', async () => {
    let executed = 0;
    const echo = tool('echo', async (args) => {
      executed += 1;
      return `echo:${String(args.text ?? '')}`;
    });
    const replies = [call('echo', { text: 'hello' }), 'Done: hello.'];
    const run = await createAgentRun({ goal: 'Echo hello and report back.' });
    const done = await executeAgentRun(run, {
      tools: [echo],
      systemPrompt: 'SYSTEM',
      runTextTurn: async () => replies.shift() ?? '',
      maxSteps: 4
    });
    assert.equal(done.status, 'done');
    assert.equal(done.result, 'Done: hello.');
    assert.equal(done.modelSteps, 2);
    assert.equal(executed, 1);
    assert.deepEqual(done.usedTools.map((t) => t.name), ['echo']);
    assert.ok(done.steps.some((s) => s.kind === 'tool_call' && s.name === 'echo'));
    assert.ok(done.steps.some((s) => s.kind === 'tool_result' && s.content === 'echo:hello'));
    assert.equal(done.steps.at(-1)?.kind, 'answer');
    assert.ok(done.messages.some((m) => m.role === 'user' && m.content.includes('echo:hello')));
  });

  it('pauses for approval, executes on Allow, and continues to completion', async () => {
    let executed = 0;
    const danger = tool(
      'danger',
      async () => {
        executed += 1;
        return 'danger done';
      },
      true
    );
    let turns = 0;
    const runTextTurn = async () =>
      turns++ === 0 ? call('danger') : 'Finished after approval.';
    const options: AgentLoopOptions = {
      tools: [danger],
      systemPrompt: 'SYSTEM',
      runTextTurn,
      maxSteps: 4
    };
    const run = await createAgentRun({ goal: 'Run the guarded tool.' });
    const paused = await executeAgentRun(run, options);
    assert.equal(paused.status, 'awaiting_approval');
    assert.equal(paused.pendingApproval?.toolName, 'danger');
    assert.equal(executed, 0);

    const resolved = await resolveAgentApproval(paused, true, options);
    assert.equal(resolved.status, 'queued');
    assert.equal(executed, 1);
    assert.equal(resolved.usedTools.length, 1);

    const finished = await executeAgentRun(resolved, options);
    assert.equal(finished.status, 'done');
    assert.equal(finished.result, 'Finished after approval.');
    assert.equal(executed, 1);
  });

  it('denies a guarded tool without executing it and lets the model continue', async () => {
    let executed = 0;
    const danger = tool(
      'danger',
      async () => {
        executed += 1;
        return 'danger done';
      },
      true
    );
    let turns = 0;
    const options: AgentLoopOptions = {
      tools: [danger],
      systemPrompt: 'SYSTEM',
      runTextTurn: async () => (turns++ === 0 ? call('danger') : 'Okay, skipped it.'),
      maxSteps: 4
    };
    const run = await createAgentRun({ goal: 'Try guarded tool.' });
    const paused = await executeAgentRun(run, options);
    const resolved = await resolveAgentApproval(paused, false, options);
    assert.equal(executed, 0);
    assert.equal(resolved.usedTools.length, 0);
    const finished = await executeAgentRun(resolved, options);
    assert.equal(finished.status, 'done');
    assert.equal(finished.result, 'Okay, skipped it.');
    assert.ok(
      finished.steps.some((s) => s.kind === 'approval' && s.content?.includes('Denied'))
    );
  });

  it('recovers from an unknown tool call and can finish', async () => {
    const replies = [call('missing_tool'), 'Recovered without it.'];
    const run = await createAgentRun({ goal: 'Call an unknown tool first.' });
    const done = await executeAgentRun(run, {
      tools: [tool('echo', async () => 'ok')],
      systemPrompt: 'SYSTEM',
      runTextTurn: async () => replies.shift() ?? '',
      maxSteps: 3
    });
    assert.equal(done.status, 'done');
    assert.equal(done.result, 'Recovered without it.');
    assert.ok(done.steps.some((s) => s.kind === 'tool_call' && s.content?.includes('Unknown tool')));
  });

  it('makes a final answer pass when the step budget is exhausted', async () => {
    let calls = 0;
    const echo = tool('echo', async () => 'ok');
    const run = await createAgentRun({ goal: 'Use one tool.' });
    const done = await executeAgentRun(run, {
      tools: [echo],
      systemPrompt: 'TOOL SYSTEM',
      answerSystemPrompt: 'ANSWER SYSTEM',
      runTextTurn: async (_messages, options) => {
        calls += 1;
        if (calls === 1) return call('echo');
        assert.equal(options.systemPrompt, 'ANSWER SYSTEM');
        return 'Final answer under budget.';
      },
      maxSteps: 1
    });
    assert.equal(done.status, 'done');
    assert.equal(done.result, 'Final answer under budget.');
    assert.equal(calls, 2);
  });

  it('exposes delegate_task only in agent runs and keeps extra builtins available', async () => {
    const { getBuiltinTools } = await import('./tools.js');
    const namesWithContext = getBuiltinTools({ runSubagent: async () => 'ok' }).map((t) => t.name);
    assert.ok(namesWithContext.includes('create_skill'));
    assert.ok(namesWithContext.includes('schedule_automation'));
    assert.ok(namesWithContext.includes('list_automations'));
    assert.ok(namesWithContext.includes('delegate_task'));
    const namesWithoutContext = getBuiltinTools().map((t) => t.name);
    assert.ok(!namesWithoutContext.includes('delegate_task'));
  });

  it('builds an agent prompt with mode rules and tool specs', () => {
    const prompt = buildAgentSystemPrompt('BASE', [tool('echo', async () => 'ok')], {
      maxSteps: 5
    });
    assert.match(prompt, /## Agent Mode/);
    assert.match(prompt, /<tool_call>/);
    assert.match(prompt, /at most 5 model steps/);
    assert.match(prompt, /create_skill/);
    assert.doesNotMatch(prompt, /save_skill/);
    assert.match(prompt, /echo/);
  });
});

describe('agent persistence and runner', () => {
  it('persists, lists, deletes, and marks interrupted runs failed', async () => {
    const run = await createAgentRun({ goal: 'Persist me.', title: 'Persistence check' });
    const loaded = await getAgentRun(run.id);
    assert.equal(loaded?.goal, 'Persist me.');
    assert.equal(loaded?.title, 'Persistence check');
    assert.ok((await listAgentRuns()).some((item) => item.id === run.id));

    await saveAgentRun({ ...run, status: 'running' });
    const recovered = await recoverInterruptedAgentRuns();
    assert.ok(recovered >= 1);
    const afterRecover = await getAgentRun(run.id);
    assert.equal(afterRecover?.status, 'failed');
    assert.match(afterRecover?.error ?? '', /server restarted/i);

    assert.equal(await deleteAgentRun(run.id), true);
    assert.equal(await getAgentRun(run.id), null);
    assert.equal(await deleteAgentRun(run.id), false);
  });

  it('AgentRunner executes a queued goal through the tool loop', async () => {
    const echo = tool('echo', async (args) => `echo:${String(args.text ?? '')}`);
    let turn = 0;
    const runner = new AgentRunner({
      runTextTurn: async () => (turn++ === 0 ? call('echo', { text: 'runner' }) : 'Runner done.'),
      buildTools: async () => [echo],
      buildSystemPrompt: async () => 'RUNNER SYSTEM',
      buildAnswerSystemPrompt: async () => 'RUNNER ANSWER',
      maxSteps: 4
    });
    const created = await runner.enqueuePrompt({ goal: 'Runner persistence check.' });
    const finished = await runner.waitForRun(created.id, 5_000);
    assert.ok(finished);
    assert.equal(finished.status, 'done');
    assert.equal(finished.result, 'Runner done.');
    assert.deepEqual(finished.usedTools.map((t) => t.name), ['echo']);
    const stored = await getAgentRun(created.id);
    assert.equal(stored?.status, 'done');
  });

  it('cancels a paused run before approval', async () => {
    const danger = tool('danger', async () => 'ran', true);
    const runner = new AgentRunner({
      runTextTurn: async () => call('danger'),
      buildTools: async () => [danger],
      buildSystemPrompt: async () => 'SYS',
      maxSteps: 2
    });
    const created = await runner.enqueuePrompt({ goal: 'Pause then cancel.' });
    let run: AgentRun | null = null;
    for (let i = 0; i < 50; i += 1) {
      run = await getAgentRun(created.id);
      if (run?.status === 'awaiting_approval') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(run?.status, 'awaiting_approval');
    const cancelled = await runner.cancelRun(created.id);
    assert.equal(cancelled?.status, 'cancelled');
    assert.equal((await getAgentRun(created.id))?.status, 'cancelled');
  });

  it('preserves a cancel requested while a tool is still running', async () => {
    let releaseTool!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    let markStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    let turns = 0;
    const slow = tool('slow', async () => {
      markStarted();
      await gate;
      return 'slow done';
    });
    const runner = new AgentRunner({
      runTextTurn: async () => {
        turns += 1;
        return turns === 1 ? call('slow') : 'Should not be reached';
      },
      buildTools: async () => [slow],
      buildSystemPrompt: async () => 'SYS',
      maxSteps: 4
    });
    const created = await runner.enqueuePrompt({ goal: 'Run a slow tool.' });
    await started;
    const cancelled = await runner.cancelRun(created.id);
    assert.equal(cancelled?.cancelRequested, true);
    releaseTool();
    const finished = await runner.waitForRun(created.id, 5_000);
    assert.equal(finished?.status, 'cancelled');
    assert.equal((await getAgentRun(created.id))?.status, 'cancelled');
    assert.equal(turns, 1);
  });

  it('serializes concurrent approvals so a guarded tool executes once', async () => {
    let executed = 0;
    let releaseTool!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseTool = resolve;
    });
    const danger = tool(
      'danger',
      async () => {
        executed += 1;
        await gate;
        return 'danger done';
      },
      true
    );
    let turns = 0;
    const runner = new AgentRunner({
      runTextTurn: async () => (turns++ === 0 ? call('danger') : 'Finished after approval.'),
      buildTools: async () => [danger],
      buildSystemPrompt: async () => 'SYS',
      maxSteps: 4
    });
    const created = await runner.enqueuePrompt({ goal: 'Approve race.' });
    let run: AgentRun | null = null;
    for (let i = 0; i < 50; i += 1) {
      run = await getAgentRun(created.id);
      if (run?.status === 'awaiting_approval') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(run?.status, 'awaiting_approval');
    const first = runner.resolveApproval(created.id, true);
    const second = runner.resolveApproval(created.id, true);
    await new Promise((resolve) => setTimeout(resolve, 25));
    releaseTool();
    const results = await Promise.allSettled([first, second]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
    assert.equal(executed, 1);
    const finished = await runner.waitForRun(created.id, 5_000);
    assert.equal(finished?.status, 'done');
    assert.equal(finished?.result, 'Finished after approval.');
  });

  it('ignores malformed run files when listing', async () => {
    const { AGENT_RUNS_DIR } = await import('./config.js');
    await fs.mkdir(AGENT_RUNS_DIR, { recursive: true });
    const badPath = path.join(AGENT_RUNS_DIR, 'run_malformed.json');
    await fs.writeFile(badPath, JSON.stringify({ id: 'run_malformed', steps: [] }), 'utf8');
    const runs = await listAgentRuns();
    assert.ok(Array.isArray(runs));
    assert.ok(!runs.some((item) => item.id === 'run_malformed'));
    await fs.unlink(badPath);
  });
});
