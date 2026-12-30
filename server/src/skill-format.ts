export const MAX_SKILL_BODY_CHARS = 8000;
export const MAX_SKILL_DESCRIPTION_CHARS = 200;

function unquoteYamlValue(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

export function capSkillBody(body: string, maxChars = MAX_SKILL_BODY_CHARS): {
  body: string;
  truncated: boolean;
} {
  if (body.length <= maxChars) {
    return { body, truncated: false };
  }
  return {
    body: `${body.slice(0, maxChars).trimEnd()}\n\n[Truncated: skill body exceeded ${maxChars} character limit.]`,
    truncated: true
  };
}

export function parseSkillMarkdown(
  rawContent: string,
  fallbackName: string
): { name: string; description: string; body: string } | null {
  const normalized = rawContent.replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) {
    return null;
  }

  const endIdx = normalized.indexOf('\n---', 4);
  if (endIdx === -1) {
    return null;
  }

  const afterClose = normalized.slice(endIdx + 4);
  if (afterClose.length > 0 && !afterClose.startsWith('\n')) {
    return null;
  }

  const frontmatter = normalized.slice(4, endIdx);
  const body = afterClose.replace(/^\n+/, '').trim();

  let name = '';
  let description = '';

  const lines = frontmatter.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const match = line.match(/^([a-zA-Z0-9_-]+)\s*:\s*(.*)$/);
    if (!match) continue;

    const key = match[1].toLowerCase();
    const rawVal = match[2].trim();

    if (rawVal === '|' || rawVal === '>') {
      const blockLines: string[] = [];
      while (i + 1 < lines.length && /^[ \t]+/.test(lines[i + 1])) {
        i += 1;
        blockLines.push(lines[i].trim());
      }
      const joined = blockLines.join(' ').trim();
      if (key === 'name' && !name) name = joined;
      if (key === 'description' && !description) description = joined;
      continue;
    }

    const val = unquoteYamlValue(rawVal);
    if (key === 'name' && !name) name = val;
    if (key === 'description' && !description) description = val;
  }

  const resolvedName = name || fallbackName.trim();
  if (!resolvedName || !description) {
    return null;
  }

  return {
    name: resolvedName,
    description,
    body
  };
}
