import test from 'node:test';
import assert from 'node:assert/strict';
import { getComputerTools } from './computer.js';

test('computer_use exposes desktop actions and always asks for approval', async () => {
  const tools = getComputerTools();
  assert.equal(tools.length, 1);
  const tool = tools[0]!;
  assert.equal(tool.name, 'computer_use');
  assert.equal(await tool.needsApproval?.({ action: 'list_windows' }), true);
  const actions = (tool.inputSchema as { properties?: { action?: { enum?: string[] } } }).properties?.action?.enum;
  assert.deepEqual(actions, ['screenshot', 'list_windows', 'launch', 'move', 'click', 'scroll', 'type', 'key']);
  assert.match(await tool.execute({ action: 'bogus' }), /unknown action/i);
  assert.match(await tool.execute({ action: 'click' }), /"x" and "y" are required/i);
  assert.match(await tool.execute({ action: 'scroll', x: 10 }), /"x" and "y" are required/i);
});
