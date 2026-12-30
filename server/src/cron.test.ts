import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { nextCronRun, normalizeCronExpression, parseCronExpression } from './cron.js';

describe('cron expression parsing', () => {
  it('normalizes whitespace', () => {
    assert.equal(normalizeCronExpression('  0   9 * *   1-5 '), '0 9 * * 1-5');
  });

  it('parses wildcards, lists, ranges, steps, and Sunday as 7', () => {
    const schedule = parseCronExpression('*/15 8-10 1,15 * 5-7');
    assert.deepEqual([...schedule.minutes].sort((a, b) => a - b), [0, 15, 30, 45]);
    assert.deepEqual([...schedule.hours].sort((a, b) => a - b), [8, 9, 10]);
    assert.deepEqual([...schedule.daysOfMonth].sort((a, b) => a - b), [1, 15]);
    assert.deepEqual([...schedule.daysOfWeek].sort((a, b) => a - b), [0, 5, 6]);
    assert.equal(schedule.domRestricted, true);
    assert.equal(schedule.dowRestricted, true);
  });

  it('rejects malformed expressions and out-of-range values', () => {
    assert.throws(() => parseCronExpression('0 9 * *'), /5 fields/);
    assert.throws(() => parseCronExpression('60 9 * * *'), /minute values must be 0-59/);
    assert.throws(() => parseCronExpression('0 24 * * *'), /hour values must be 0-23/);
    assert.throws(() => parseCronExpression('0 9 0 * *'), /day-of-month values must be 1-31/);
    assert.throws(() => parseCronExpression('0 9 * 13 *'), /month values must be 1-12/);
    assert.throws(() => parseCronExpression('0 9 * * 8'), /day-of-week values must be 0-7/);
    assert.throws(() => parseCronExpression('*/0 * * * *'), /step must be at least 1/);
    assert.throws(() => parseCronExpression('5-1 * * * *'), /starts after it ends/);
    assert.throws(() => parseCronExpression('x * * * *'), /must be a number/);
  });
});

describe('cron next-run calculation', () => {
  it('returns the next matching minute strictly after the given time', () => {
    const from = new Date(2026, 0, 5, 10, 7, 30);
    const next = nextCronRun('*/15 * * * *', from);
    assert.equal(next.getFullYear(), 2026);
    assert.equal(next.getMonth(), 0);
    assert.equal(next.getDate(), 5);
    assert.equal(next.getHours(), 10);
    assert.equal(next.getMinutes(), 15);
    assert.equal(next.getSeconds(), 0);
  });

  it('handles exact boundary times without repeating the same minute', () => {
    const from = new Date(2026, 0, 5, 10, 0, 0);
    const next = nextCronRun('0 * * * *', from);
    assert.equal(next.getHours(), 11);
    assert.equal(next.getMinutes(), 0);
  });

  it('finds weekdays at a set time', () => {
    // 2026-01-09 is a Friday; next weekday 09:00 should be Monday 2026-01-12.
    const from = new Date(2026, 0, 9, 10, 0, 0);
    const next = nextCronRun('0 9 * * 1-5', from);
    assert.equal(next.getDay(), 1);
    assert.equal(next.getDate(), 12);
    assert.equal(next.getHours(), 9);
    assert.equal(next.getMinutes(), 0);
  });

  it('handles fixed day-of-month and month schedules across a year boundary', () => {
    const from = new Date(2026, 11, 20, 12, 0, 0);
    const next = nextCronRun('30 14 2 1 *', from);
    assert.equal(next.getFullYear(), 2027);
    assert.equal(next.getMonth(), 0);
    assert.equal(next.getDate(), 2);
    assert.equal(next.getHours(), 14);
    assert.equal(next.getMinutes(), 30);
  });

  it('uses OR semantics when both day-of-month and day-of-week are restricted', () => {
    // From Monday 2026-01-05 10:00, "0 9 13 * 5" matches Friday Jan 9 before the 13th.
    const next = nextCronRun('0 9 13 * 5', new Date(2026, 0, 5, 10, 0, 0));
    assert.equal(next.getDay(), 5);
    assert.equal(next.getDate(), 9);
    assert.equal(next.getHours(), 9);
  });

  it('fails clearly when no run exists within a year', () => {
    assert.throws(
      () => nextCronRun('0 0 29 2 *', new Date(2026, 0, 1, 0, 0, 0)),
      /no matching run within the next year/
    );
  });
});
