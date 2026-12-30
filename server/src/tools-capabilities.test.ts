import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { formatCapabilitySummary, formatTextToolPromptSection, type UnifiedTool } from './tools.js';

function makeTool(partial: Partial<UnifiedTool> & Pick<UnifiedTool, 'name'>): UnifiedTool {
  return {
    displayName: partial.name,
    description: `${partial.name} tool`,
    inputSchema: { type: 'object', properties: {} },
    source: 'builtin',
    requireConfirm: false,
    execute: async () => 'ok',
    ...partial
  };
}

describe('capability summaries for voice and typed chat', () => {
  it('describes the new agent capabilities from active tools', () => {
    const summary = formatCapabilitySummary([
      makeTool({ name: 'jot_note' }),
      makeTool({ name: 'web_search' }),
      makeTool({ name: 'web_fetch' }),
      makeTool({ name: 'load_skill' }),
      makeTool({ name: 'create_skill' }),
      makeTool({ name: 'schedule_automation' }),
      makeTool({ name: 'list_automations' }),
      makeTool({ name: 'take_photo' }),
      makeTool({
        name: 'plugin__notes__search',
        source: 'mcp',
        serverId: 'plugin__notes__mcp',
        serverName: 'Notes'
      })
    ]);
    assert.match(summary, /search the web and read pages/);
    assert.match(summary, /load installed skills/);
    assert.match(summary, /create or update reusable skills/);
    assert.match(summary, /schedule recurring or one-time automations/);
    assert.match(summary, /list scheduled automations/);
    assert.match(summary, /take photos when vision is on/);
    assert.match(summary, /1 connected plugin or MCP tool \(plugin__notes__search\)/);
    assert.match(summary, /When asked what you can do, mention these abilities plainly/);
  });

  it('returns an empty summary when no extra capabilities are present', () => {
    assert.equal(formatCapabilitySummary([makeTool({ name: 'jot_note' })]), '');
  });

  it('includes the capability summary in the text chat tool prompt', () => {
    const section = formatTextToolPromptSection([
      makeTool({ name: 'web_search' }),
      makeTool({ name: 'schedule_automation' })
    ]);
    assert.match(section, /search the web/);
    assert.match(section, /schedule recurring or one-time automations/);
    assert.match(section, /<tool_call>/);
    assert.match(section, /- web_search\(/);
  });
});
