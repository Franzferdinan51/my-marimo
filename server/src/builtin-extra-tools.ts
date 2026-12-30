import type { UnifiedTool } from './tools.js';
import { createAutomation, loadAutomations, scheduleFromToolArgs } from './automations.js';
import { saveSkill } from './skills.js';
import { fetchUrlText, searchWeb } from './web-fetch.js';

/**
 * Extra Hermes-style agent tools: skill self-authoring, scheduled automations,
 * and (only in Agent runs) bounded subagent delegation.
 */
export function getExtraBuiltinTools(
  runSubagent?: (input: { goal: string; context?: string }) => Promise<string>
): UnifiedTool[] {
  const tools: UnifiedTool[] = [
    {
      name: 'create_skill',
      displayName: 'create_skill',
      description: 'Create or update a local reusable skill (Markdown instructions) in data/skills/.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Skill slug (letters, numbers, hyphens).' },
          description: { type: 'string', description: 'One-line trigger description (200 chars max).' },
          body: { type: 'string', description: 'Full Markdown instructions for the skill.' }
        },
        required: ['name', 'description', 'body'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        try {
          const saved = await saveSkill({
            name: typeof args.name === 'string' ? args.name : '',
            description: typeof args.description === 'string' ? args.description : '',
            body: typeof args.body === 'string' ? args.body : ''
          });
          return `${saved.created ? 'Created' : 'Updated'} skill "${saved.skill.name}" at ${saved.skill.filePath}.`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'schedule_automation',
      displayName: 'schedule_automation',
      description: 'Schedule a recurring or one-time autonomous agent task.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'Short automation name.' },
          prompt: { type: 'string', description: 'Goal the agent should complete each time.' },
          kind: {
            type: 'string',
            enum: ['interval', 'daily', 'once', 'cron'],
            description: 'Schedule type.'
          },
          minutes: { type: 'integer', description: 'Interval minutes (kind=interval).' },
          time: { type: 'string', description: 'Local HH:MM daily time (kind=daily).' },
          at: { type: 'string', description: 'ISO date-time for a one-time run (kind=once).' },
          expression: {
            type: 'string',
            description:
              'Five-field cron expression in server local time (kind=cron): minute hour day-of-month month day-of-week.'
          }
        },
        required: ['name', 'prompt', 'kind'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        try {
          const schedule = scheduleFromToolArgs(args);
          const automation = await createAutomation({
            name: typeof args.name === 'string' ? args.name : '',
            prompt: typeof args.prompt === 'string' ? args.prompt : '',
            schedule
          });
          return `Scheduled automation "${automation.name}" (${automation.id}); next run ${automation.nextRunAt}.`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'list_automations',
      displayName: 'list_automations',
      description: 'List scheduled autonomous agent tasks and their next/last run.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async () => {
        const automations = await loadAutomations();
        if (automations.length === 0) return 'No automations are scheduled.';
        return automations
          .map((item) => {
            const schedule =
              item.schedule.kind === 'interval'
                ? `every ${item.schedule.minutes}m`
                : item.schedule.kind === 'daily'
                  ? `daily at ${item.schedule.time}`
                  : item.schedule.kind === 'cron'
                    ? `cron "${item.schedule.expression}"`
                    : `once at ${item.schedule.at}`;
            return `- ${item.id} | ${item.name} | ${schedule} | ${item.enabled ? 'enabled' : 'paused'} | next ${item.nextRunAt}${item.lastStatus ? ` | last ${item.lastStatus}` : ''}`;
          })
          .join('\n');
      }
    },
    {
      name: 'web_search',
      displayName: 'web_search',
      description: 'Search the public web (DuckDuckGo Lite) and return titles, URLs, and snippets.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search query.' },
          limit: { type: 'integer', description: 'Number of results (1-8, default 5).' }
        },
        required: ['query'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const query = typeof args.query === 'string' ? args.query.trim() : '';
        if (!query) return 'Error: "query" is required.';
        const limit = typeof args.limit === 'number' ? args.limit : 5;
        try {
          const results = await searchWeb(query, limit);
          if (results.length === 0) {
            return `No web results found for "${query}".`;
          }
          return results
            .map((result, index) => `${index + 1}. ${result.title}\n${result.url}${result.snippet ? `\n${result.snippet}` : ''}`)
            .join('\n\n');
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    },
    {
      name: 'web_fetch',
      displayName: 'web_fetch',
      description: 'Fetch a public http(s) URL and return clean readable text (local/private addresses are blocked).',
      inputSchema: {
        type: 'object',
        properties: {
          url: { type: 'string', description: 'Public http:// or https:// URL to read.' },
          max_chars: { type: 'integer', description: 'Maximum characters to return (200-8000, default 8000).' }
        },
        required: ['url'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const url = typeof args.url === 'string' ? args.url.trim() : '';
        if (!url) return 'Error: "url" is required.';
        const maxChars = typeof args.max_chars === 'number' ? args.max_chars : 8000;
        try {
          const page = await fetchUrlText(url, maxChars);
          const header = `URL: ${page.finalUrl}\nContent-Type: ${page.contentType}${page.truncated ? ' (truncated)' : ''}`;
          return `${header}\n\n${page.text || '(no readable text found)'}`;
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }
  ];

  if (runSubagent) {
    tools.push({
      name: 'delegate_task',
      displayName: 'delegate_task',
      description: 'Delegate a bounded side inquiry to an isolated subagent and return its summary.',
      inputSchema: {
        type: 'object',
        properties: {
          goal: { type: 'string', description: 'Specific task for the subagent.' },
          context: { type: 'string', description: 'Optional background the subagent needs.' }
        },
        required: ['goal'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      execute: async (args) => {
        const goal = typeof args.goal === 'string' ? args.goal.trim() : '';
        if (!goal) return 'Error: "goal" is required.';
        const extra =
          typeof args.context === 'string' && args.context.trim()
            ? args.context.trim()
            : undefined;
        return runSubagent({ goal, context: extra });
      }
    });
  }

  return tools;
}
