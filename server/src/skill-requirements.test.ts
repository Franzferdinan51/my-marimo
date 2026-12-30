import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

import {
  evaluateSkillEligibility,
  parseSkillRequirements
} from './skill-requirements.js';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-skill-req-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;
const { formatSkillCatalog, listSkills, loadSkillByName } = await import('./skills.js');

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('OpenClaw/Hermes skill requirement parsing', () => {
  it('parses inline JSON metadata.openclaw requirements', () => {
    const raw = `---
name: notion-sync
description: Sync notes with Notion.
metadata: {"openclaw":{"requires":{"env":["NOTION_TOKEN"],"bins":["curl"],"anyBins":["jq","yq"],"config":["notion.workspace"]},"os":["darwin","linux"],"always":true,"primaryEnv":"NOTION_TOKEN","envVars":[{"name":"NOTION_TOKEN","required":true,"description":"API token"}]}}
---
# Body
`;
    const req = parseSkillRequirements(raw);
    assert.deepEqual(req.env, ['NOTION_TOKEN']);
    assert.deepEqual(req.bins, ['curl']);
    assert.deepEqual(req.anyBins, ['jq', 'yq']);
    assert.deepEqual(req.config, ['notion.workspace']);
    assert.deepEqual(req.os, ['darwin', 'linux']);
    assert.equal(req.always, true);
    assert.equal(req.primaryEnv, 'NOTION_TOKEN');
    assert.deepEqual(req.envVars, [
      { name: 'NOTION_TOKEN', required: true, description: 'API token' }
    ]);
  });

  it('parses block YAML metadataclauses and clawdbot alias', () => {
    const raw = `---
name: block-skill
description: Block metadata skill.
metadata:
  clawdbot:
    requires:
      env:
        - FIRST_KEY
        - SECOND_KEY
      bins:
        - git
      anyBins: [ffmpeg, avconv]
    os: [linux]
    envVars:
      - name: FIRST_KEY
        required: true
      - name: OPTIONAL_KEY
        required: false
---
# Body
`;
    const req = parseSkillRequirements(raw);
    assert.deepEqual(req.env, ['FIRST_KEY', 'SECOND_KEY']);
    assert.deepEqual(req.bins, ['git']);
    assert.deepEqual(req.anyBins, ['ffmpeg', 'avconv']);
    assert.deepEqual(req.os, ['linux']);
    assert.deepEqual(req.envVars, [
      { name: 'FIRST_KEY', required: true },
      { name: 'OPTIONAL_KEY', required: false }
    ]);
  });

  it('returns empty requirements when frontmatter has no metadata', () => {
    const req = parseSkillRequirements('---\nname: plain\ndescription: Plain skill.\n---\n# Body');
    assert.deepEqual(req.env, []);
    assert.deepEqual(req.bins, []);
    assert.equal(req.always, false);
  });
});

describe('skill eligibility evaluation', () => {
  it('reports every missing env, binary, os, and config requirement', async () => {
    const req = parseSkillRequirements(`---
name: gated
description: Gated skill.
metadata:
  openclaw:
    requires:
      env: [API_KEY, OTHER_KEY]
      bins: [missing-bin]
      anyBins: [missing-a, missing-b]
      config: [features.sync]
    os: [linux]
---
body`);
    const result = await evaluateSkillEligibility(req, {
      env: { API_KEY: 'set' },
      platform: 'darwin',
      hasBin: async () => false,
      settings: { features: { sync: false } }
    });
    assert.equal(result.eligible, false);
    assert.ok(result.missing.some((m) => m.includes('os: requires linux')));
    assert.ok(result.missing.includes('env OTHER_KEY'));
    assert.ok(result.missing.includes('binary missing-bin'));
    assert.ok(result.missing.includes('one of binaries missing-a, missing-b'));
    assert.ok(result.missing.includes('config features.sync'));
  });

  it('is eligible when every gate is satisfied', async () => {
    const req = parseSkillRequirements(`---
name: ready
description: Ready skill.
metadata: {"openclaw":{"requires":{"env":["API_KEY"],"bins":["git"],"anyBins":["jq","yq"],"config":["features.sync"]},"os":["macos"]}}
---`);
    const result = await evaluateSkillEligibility(req, {
      env: { API_KEY: 'set' },
      platform: 'darwin',
      hasBin: async (bin) => bin === 'git' || bin === 'jq',
      settings: { features: { sync: true } }
    });
    assert.equal(result.eligible, true);
    assert.deepEqual(result.missing, []);
  });
});

describe('gated skills in the catalog and loader', () => {
  it('hides unavailable skills from the prompt and refuses load_skill', async () => {
    const skillDir = path.join(tmpDir, 'skills', 'gated-skill');
    await fs.mkdir(skillDir, { recursive: true });
    await fs.writeFile(
      path.join(skillDir, 'SKILL.md'),
      `---
name: gated-skill
description: Needs an impossible binary.
metadata: {"openclaw":{"requires":{"env":["MARIMO_E2E_MISSING_ENV"],"bins":["marimo-no-such-binary-xyz"]}}}
---
# Gated
Should not load by default.
`
    );
    const readyDir = path.join(tmpDir, 'skills', 'ready-skill');
    await fs.mkdir(readyDir, { recursive: true });
    await fs.writeFile(
      path.join(readyDir, 'SKILL.md'),
      `---
name: ready-skill
description: Always ready.
---
# Ready
Load me.
`
    );

    const listed = await listSkills();
    const gated = listed.find((s) => s.name === 'gated-skill');
    const ready = listed.find((s) => s.name === 'ready-skill');
    assert.equal(gated?.eligible, false);
    assert.ok(gated?.missingRequirements?.some((item) => item.includes('MARIMO_E2E_MISSING_ENV')));
    assert.equal(ready?.eligible, true);

    const catalog = formatSkillCatalog(listed);
    assert.match(catalog, /ready-skill/);
    assert.doesNotMatch(catalog, /gated-skill/);

    assert.equal(await loadSkillByName('gated-skill'), null);
    const forced = await loadSkillByName('gated-skill', { allowIneligible: true });
    assert.equal(forced?.name, 'gated-skill');
    assert.match(forced?.body ?? '', /Should not load by default/);
    assert.equal((await loadSkillByName('ready-skill'))?.name, 'ready-skill');
  });
});
