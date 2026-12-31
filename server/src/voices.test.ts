import test from 'node:test';
import assert from 'node:assert/strict';
import { isSafeVoiceFile, listAllVoices, listPresetVoices, resolveVoiceFile, VOICE_PRESETS } from './voices.js';

test('ships multiple built-in preset voices with resolvable WAV clips', async () => {
  const presets = await listPresetVoices();
  assert.ok(presets.length >= 10, `expected at least 10 presets, got ${presets.length}`);
  assert.ok(presets.some((preset) => preset.language === 'en'));
  assert.ok(presets.some((preset) => preset.language === 'zh'));
  for (const preset of presets) {
    const resolved = await resolveVoiceFile(preset.file);
    assert.ok(resolved, `preset ${preset.file} should resolve on disk`);
  }
});

test('lists preset files before custom uploads', async () => {
  const { voices, presets, custom } = await listAllVoices();
  assert.deepEqual(
    voices.slice(0, presets.length),
    presets.map((preset) => preset.file)
  );
  for (const file of custom) {
    assert.ok(voices.includes(file));
  }
  assert.equal(new Set(voices).size, voices.length);
});

test('rejects unsafe voice filenames and traversal', async () => {
  assert.equal(isSafeVoiceFile('../samantha.wav'), false);
  assert.equal(isSafeVoiceFile('../../etc/passwd'), false);
  assert.equal(isSafeVoiceFile('samantha.mp3'), false);
  assert.equal(isSafeVoiceFile(''), false);
  assert.equal(await resolveVoiceFile('../config.ts'), null);
  assert.equal(await resolveVoiceFile('not-a-real-voice.wav'), null);
  assert.equal(new Set(VOICE_PRESETS.map((preset) => preset.file)).size, VOICE_PRESETS.length);
});
