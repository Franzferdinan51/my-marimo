import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, describe, it } from 'node:test';

const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'marimo-skills-test-'));
process.env.MARIMO_DATA_DIR = tmpDir;

const {
  archiveSkill,
  formatSkillCatalog,
  listSkills,
  loadSkillByName,
  normalizeSkillSlug,
  saveSkill
} = await import('./skills.js');

after(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('skill authoring', () => {
  it('normalizes safe skill slugs and rejects empty names', () => {
    assert.equal(normalizeSkillSlug('Daily Review'), 'daily-review');
    assert.equal(normalizeSkillSlug('  ...  '), null);
    assert.equal(normalizeSkillSlug('../../etc/passwd'), 'etc-passwd');
  });

  it('creates, lists, updates, loads, and archives a skill without deleting it', async () => {
    const created = await saveSkill({
      name: 'Daily Review',
      description: 'Run an evening review of notes and reminders.',
      body: '1. Read today note.\n2. List open reminders.\n3. Summarize.'
    });
    assert.equal(created.created, true);
    assert.equal(created.skill.name, 'daily-review');
    assert.equal(created.skill.filePath, 'skills/daily-review/SKILL.md');

    const raw = await fs.readFile(path.join(tmpDir, 'skills/daily-review/SKILL.md'), 'utf8');
    assert.match(raw, /^---\nname: daily-review\ndescription: /);
    assert.match(raw, /##|1\. Read today note/);

    const listed = await listSkills();
    assert.equal(listed.length, 1);
    assert.equal(listed[0].description, 'Run an evening review of notes and reminders.');
    assert.ok(listed[0].updatedAt);

    const loaded = await loadSkillByName('daily-review');
    assert.equal(loaded?.name, 'daily-review');
    assert.match(loaded?.body ?? '', /List open reminders/);

    const updated = await saveSkill({
      name: 'daily-review',
      description: 'Updated description.',
      body: 'Only one step now.'
    });
    assert.equal(updated.created, false);
    const reloaded = await loadSkillByName('daily-review');
    assert.equal(reloaded?.description, 'Updated description.');
    assert.equal(reloaded?.body, 'Only one step now.');

    const archived = await archiveSkill('daily-review');
    assert.equal(archived.archived, true);
    assert.match(archived.archivePath ?? '', /^skills\/\.archive\/daily-review-/);
    assert.deepEqual(await listSkills(), []);
    assert.equal(await loadSkillByName('daily-review'), null);
    assert.equal((await archiveSkill('daily-review')).archived, false);
  });

  it('validates description and body limits', async () => {
    await assert.rejects(
      () => saveSkill({ name: 'empty-body', description: 'desc', body: '   ' }),
      /body is required/i
    );
    await assert.rejects(
      () => saveSkill({ name: 'no-desc', description: ' ', body: 'body' }),
      /description is required/i
    );
    await assert.rejects(
      () => saveSkill({ name: 'long-desc', description: 'x'.repeat(201), body: 'body' }),
      /200 characters or fewer/i
    );
    await assert.rejects(
      () => saveSkill({ name: 'long-body', description: 'desc', body: 'x'.repeat(8001) }),
      /8000 characters or fewer/i
    );
    await assert.rejects(
      () => saveSkill({ name: '***', description: 'desc', body: 'body' }),
      /Skill name must contain/i
    );
  });

  it('archives a hand-authored skill whose dirName differs from its display name', async () => {
    const dir = path.join(tmpDir, 'skills/legacy_skill');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: Legacy Name\ndescription: Legacy desc\n---\n\nLegacy body.\n',
      'utf8'
    );
    const listed = await listSkills();
    const entry = listed.find((skill) => skill.dirName === 'legacy_skill');
    assert.ok(entry);
    assert.equal(entry?.name, 'Legacy Name');
    assert.equal(entry?.filePath, 'skills/legacy_skill/SKILL.md');
    const loaded = await loadSkillByName('legacy_skill');
    assert.equal(loaded?.name, 'Legacy Name');
    const archived = await archiveSkill('legacy_skill');
    assert.equal(archived.archived, true);
    assert.match(archived.archivePath ?? '', /^skills\/\.archive\/legacy_skill-/);
    assert.equal(await loadSkillByName('legacy_skill'), null);
  });

  it('updates an existing skill in place when its folder name is not a slug', async () => {
    const dir = path.join(tmpDir, 'skills/legacy_skill');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(
      path.join(dir, 'SKILL.md'),
      '---\nname: Legacy Name\ndescription: Legacy desc\n---\n\nOld body.\n',
      'utf8'
    );
    const saved = await saveSkill({
      name: 'legacy_skill',
      description: 'Updated desc',
      body: 'Updated body.'
    });
    assert.equal(saved.created, false);
    assert.equal(saved.skill.dirName, 'legacy_skill');
    assert.equal(saved.skill.filePath, 'skills/legacy_skill/SKILL.md');
    const skills = await listSkills();
    assert.equal(skills.length, 1);
    assert.equal(skills[0].dirName, 'legacy_skill');
    assert.equal(skills[0].description, 'Updated desc');
    const dirs = await fs.readdir(path.join(tmpDir, 'skills'));
    assert.deepEqual(dirs.filter((name) => !name.startsWith('.')), ['legacy_skill']);
  });

  it('formats installed skills into a prompt catalog', async () => {
    await saveSkill({ name: 'catalog-test', description: 'Catalog entry', body: 'Steps.' });
    const catalog = formatSkillCatalog(await listSkills());
    assert.match(catalog, /## Skills \(on demand\)/);
    assert.match(catalog, /- catalog-test: Catalog entry/);
    assert.match(catalog, /load_skill/);
    assert.equal(formatSkillCatalog([]), '');
    await archiveSkill('catalog-test');
  });
});
