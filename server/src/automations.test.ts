import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-auto-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const {
  AutomationScheduler,
  computeNextRun,
  createAutomation,
  deleteAutomation,
  loadAutomations,
  recoverStaleAutomationRuns,
  saveAutomations,
  scheduleFromToolArgs,
  updateAutomation,
  validateSchedule
} = await import('./automations.js');

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await fs.rm(path.join(tmpDir, 'automations.json'), { force: true });
});

describe('automation schedules', () => {
  it('computes interval, daily, and one-time next runs', () => {
    const base = new Date('2026-03-10T08:30:00');
    assert.equal(
      computeNextRun({ kind: 'interval', minutes: 15 }, base).toString(),
      new Date(base.getTime() + 15 * 60_000).toISOString()
    );
    assert.equal(
      computeNextRun({ kind: 'daily', time: '09:00' }, base),
      new Date('2026-03-10T09:00:00').toISOString()
    );
    assert.equal(
      computeNextRun({ kind: 'daily', time: '08:00' }, base),
      new Date('2026-03-11T08:00:00').toISOString()
    );
    const at = new Date(base.getTime() + 60 * 60_000);
    assert.equal(
      computeNextRun({ kind: 'once', at: at.toISOString() }, base),
      at.toISOString()
    );
  });

  it('validates schedule inputs and tool arguments', () => {
    assert.deepEqual(validateSchedule({ kind: 'interval', minutes: 30 }), {
      kind: 'interval',
      minutes: 30
    });
    assert.throws(() => validateSchedule({ kind: 'interval', minutes: 0 }));
    assert.throws(() => validateSchedule({ kind: 'daily', time: '25:00' }));
    assert.throws(() => validateSchedule({ kind: 'once', at: 'not-a-date' }));
    assert.throws(() =>
      validateSchedule({ kind: 'once', at: new Date(Date.now() - 1000).toISOString() })
    );
    assert.deepEqual(
      scheduleFromToolArgs({ kind: 'daily', time: '07:05' }, new Date('2026-01-01T00:00:00')),
      { kind: 'daily', time: '07:05' }
    );
  });
});

describe('automation CRUD and scheduler', () => {
  it('creates, updates, pauses, and deletes automations', async () => {
    const now = new Date('2026-03-10T08:00:00');
    const auto = await createAutomation(
      {
        name: 'Morning check',
        prompt: 'Summarize today.',
        schedule: { kind: 'daily', time: '09:00' }
      },
      now
    );
    assert.equal(auto.enabled, true);
    assert.equal(auto.nextRunAt, new Date('2026-03-10T09:00:00').toISOString());

    const updated = await updateAutomation(
      auto.id,
      { name: 'Morning check v2', schedule: { kind: 'interval', minutes: 10 }, enabled: false },
      now
    );
    assert.equal(updated?.name, 'Morning check v2');
    assert.equal(updated?.enabled, false);
    assert.equal(updated?.nextRunAt, new Date(now.getTime() + 10 * 60_000).toISOString());

    const listed = await loadAutomations();
    assert.equal(listed.length, 1);
    assert.equal(await deleteAutomation(auto.id), true);
    assert.equal(await deleteAutomation(auto.id), false);
    assert.deepEqual(await loadAutomations(), []);
  });

  it('serializes concurrent mutations without losing updates', async () => {
    const now = new Date('2026-03-10T08:00:00');
    const first = await createAutomation(
      {
        name: 'First',
        prompt: 'First prompt.',
        schedule: { kind: 'interval', minutes: 10 }
      },
      now
    );
    await Promise.all([
      updateAutomation(first.id, { enabled: false }, now),
      createAutomation(
        {
          name: 'Second',
          prompt: 'Second prompt.',
          schedule: { kind: 'daily', time: '10:00' }
        },
        now
      ),
      updateAutomation(first.id, { name: 'First renamed' }, now)
    ]);
    const automations = await loadAutomations();
    assert.equal(automations.length, 2);
    const firstAfter = automations.find((item) => item.id === first.id);
    assert.equal(firstAfter?.name, 'First renamed');
    assert.equal(firstAfter?.enabled, false);
    assert.ok(automations.some((item) => item.name === 'Second'));
  });

  it('recovers stale running status after a restart', async () => {
    const now = new Date('2026-03-10T08:00:00');
    const auto = await createAutomation(
      {
        name: 'Stale',
        prompt: 'Interrupted.',
        schedule: { kind: 'interval', minutes: 5 }
      },
      now
    );
    const automations = await loadAutomations();
    const entry = automations.find((item) => item.id === auto.id);
    assert.ok(entry);
    entry.lastStatus = 'running';
    await saveAutomations(automations);
    assert.equal(await recoverStaleAutomationRuns(), 1);
    const afterRecover = (await loadAutomations()).find((item) => item.id === auto.id);
    assert.equal(afterRecover?.lastStatus, 'error');
    assert.match(afterRecover?.lastError ?? '', /restarted/i);
    assert.equal(await recoverStaleAutomationRuns(), 0);
  });

  it('fires a due automation once, advances nextRunAt, and records the result', async () => {
    const now = new Date('2026-03-10T08:00:00');
    const auto = await createAutomation(
      {
        name: 'Digest',
        prompt: 'Write the digest.',
        schedule: { kind: 'interval', minutes: 5 }
      },
      now
    );
    const stored = await loadAutomations();
    stored[0].nextRunAt = new Date(now.getTime() - 60_000).toISOString();
    await saveAutomations(stored);

    const firedAt = new Date(now.getTime() + 10 * 60_000);
    const seen: string[] = [];
    const scheduler = new AutomationScheduler({
      now: () => firedAt,
      runAutomation: async (automation) => {
        seen.push(automation.id);
        return { result: 'Digest complete.' };
      }
    });
    assert.equal(await scheduler.tick(), 1);
    assert.deepEqual(seen, [auto.id]);
    const afterFirst = (await loadAutomations())[0];
    assert.equal(afterFirst.lastStatus, 'ok');
    assert.equal(afterFirst.lastResult, 'Digest complete.');
    assert.equal(afterFirst.lastRunAt, firedAt.toISOString());
    assert.equal(afterFirst.nextRunAt, new Date(firedAt.getTime() + 5 * 60_000).toISOString());
    assert.equal(await scheduler.tick(), 0);
  });

  it('skips paused automations, disables one-time jobs, and records runner errors', async () => {
    const now = new Date('2026-03-10T08:00:00');
    const paused = await createAutomation(
      {
        name: 'Paused',
        prompt: 'Do not run.',
        schedule: { kind: 'interval', minutes: 5 },
        enabled: false
      },
      now
    );
    const onceAt = new Date(now.getTime() + 60_000);
    const once = await createAutomation(
      {
        name: 'Once',
        prompt: 'Run once.',
        schedule: { kind: 'once', at: onceAt.toISOString() }
      },
      now
    );
    const all = await loadAutomations();
    const pausedEntry = all.find((item) => item.id === paused.id);
    const onceEntry = all.find((item) => item.id === once.id);
    assert.ok(pausedEntry && onceEntry);
    pausedEntry.nextRunAt = new Date(now.getTime() - 60_000).toISOString();
    await saveAutomations(all);

    const firedAt = new Date(onceAt.getTime() + 60_000);
    let runs = 0;
    const scheduler = new AutomationScheduler({
      now: () => firedAt,
      runAutomation: async (automation) => {
        runs += 1;
        assert.equal(automation.id, once.id);
        throw new Error('model offline');
      }
    });
    assert.equal(await scheduler.tick(), 1);
    assert.equal(runs, 1);
    const afterTick = await loadAutomations();
    const pausedAfter = afterTick.find((item) => item.id === paused.id);
    const onceAfter = afterTick.find((item) => item.id === once.id);
    assert.equal(pausedAfter?.enabled, false);
    assert.equal(pausedAfter?.lastRunAt, undefined);
    assert.equal(onceAfter?.enabled, false);
    assert.equal(onceAfter?.lastStatus, 'error');
    assert.equal(onceAfter?.lastError, 'model offline');
  });
});
