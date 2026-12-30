import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, sanitizeSettings } from './config.js';

test('sanitizes appearance settings into supported values', () => {
  const sanitized = sanitizeSettings({
    uiAccent: 'neon',
    uiFontScale: 'huge',
    uiReducedMotion: true,
    chatCompact: true,
    chatShowCaptions: false,
    omniCameraFacing: 'sideways',
    reminderPollSeconds: 999
  } as never);

  assert.equal(sanitized.uiAccent, DEFAULT_SETTINGS.uiAccent);
  assert.equal(sanitized.uiFontScale, DEFAULT_SETTINGS.uiFontScale);
  assert.equal(sanitized.uiReducedMotion, true);
  assert.equal(sanitized.chatCompact, true);
  assert.equal(sanitized.chatShowCaptions, false);
  assert.equal(sanitized.omniCameraFacing, DEFAULT_SETTINGS.omniCameraFacing);
  assert.equal(sanitized.reminderPollSeconds, 60);
  assert.equal(sanitized.agentComputerUseEnabled, false);
  assert.equal(sanitized.agentAutonomousMode, false);
});

test('accepts valid appearance choices and clamps reminder polling floor', () => {
  const sanitized = sanitizeSettings({
    uiAccent: 'ocean',
    uiFontScale: 'large',
    chatCompact: false,
    chatShowCaptions: true,
    omniCameraFacing: 'environment',
    reminderPollSeconds: 1
  });

  assert.equal(sanitized.uiAccent, 'ocean');
  assert.equal(sanitized.uiFontScale, 'large');
  assert.equal(sanitized.chatCompact, false);
  assert.equal(sanitized.chatShowCaptions, true);
  assert.equal(sanitized.omniCameraFacing, 'environment');
  assert.equal(sanitized.reminderPollSeconds, 5);
});

test('accepts opt-in computer use and unattended agent mode', () => {
  const sanitized = sanitizeSettings({
    agentShellEnabled: true,
    agentComputerUseEnabled: true,
    agentAutonomousMode: true
  });
  assert.equal(sanitized.agentShellEnabled, true);
  assert.equal(sanitized.agentComputerUseEnabled, true);
  assert.equal(sanitized.agentAutonomousMode, true);
});
