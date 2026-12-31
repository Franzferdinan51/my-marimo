import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VOICES_DIR } from './config.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/** Built-in reference clips shipped with the app (tracked in assets/voices/). */
export const PRESET_VOICES_DIR = path.resolve(__dirname, '../../assets/voices');

export interface VoicePreset {
  /** Filename stored in settings.omniVoiceFile and sent as ref audio. */
  file: string;
  /** Human-friendly label shown in Settings and tools. */
  name: string;
  /** Short description shown beside the name. */
  description: string;
  /** Primary language of the reference clip. */
  language: 'en' | 'zh';
}

export const VOICE_PRESETS: VoicePreset[] = [
  {
    file: 'marimo-en.wav',
    name: 'Marimo Classic (English)',
    description: 'Official MiniCPM-o English voice — calm and natural',
    language: 'en'
  },
  {
    file: 'marimo-zh.wav',
    name: 'Marimo Classic (中文)',
    description: 'Official MiniCPM-o Chinese voice',
    language: 'zh'
  },
  {
    file: 'samantha.wav',
    name: 'Samantha',
    description: 'Warm US English female',
    language: 'en'
  },
  {
    file: 'daniel.wav',
    name: 'Daniel',
    description: 'Crisp UK English male',
    language: 'en'
  },
  {
    file: 'karen.wav',
    name: 'Karen',
    description: 'Friendly Australian female',
    language: 'en'
  },
  {
    file: 'moira.wav',
    name: 'Moira',
    description: 'Soft Irish female',
    language: 'en'
  },
  {
    file: 'rishi.wav',
    name: 'Rishi',
    description: 'Clear Indian English male',
    language: 'en'
  },
  {
    file: 'tessa.wav',
    name: 'Tessa',
    description: 'Bright South African female',
    language: 'en'
  },
  {
    file: 'reed.wav',
    name: 'Reed',
    description: 'Relaxed US English male',
    language: 'en'
  },
  {
    file: 'kathy.wav',
    name: 'Kathy',
    description: 'Gentle US English female',
    language: 'en'
  },
  {
    file: 'aman.wav',
    name: 'Aman',
    description: 'Warm Indian English male',
    language: 'en'
  },
  {
    file: 'flo.wav',
    name: 'Flo',
    description: 'Lively US English female',
    language: 'en'
  },
  {
    file: 'meijia.wav',
    name: 'Meijia 美佳',
    description: 'Mandarin Chinese female (Taiwan)',
    language: 'zh'
  },
  {
    file: 'reed-zh.wav',
    name: 'Reed 中文',
    description: 'Mandarin Chinese male (mainland)',
    language: 'zh'
  }
];

const VOICE_FILE_RE = /^[A-Za-z0-9_.-]+\.wav$/i;

export function isSafeVoiceFile(name: string): boolean {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 200 &&
    VOICE_FILE_RE.test(name) &&
    !name.includes('..') &&
    path.basename(name) === name
  );
}

export function presetForFile(file: string): VoicePreset | undefined {
  return VOICE_PRESETS.find((preset) => preset.file === file);
}

export async function listUploadedVoices(): Promise<string[]> {
  try {
    const entries = await fs.readdir(VOICES_DIR);
    return entries.filter((name) => isSafeVoiceFile(name)).sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export async function listPresetVoices(): Promise<VoicePreset[]> {
  const available: VoicePreset[] = [];
  for (const preset of VOICE_PRESETS) {
    try {
      const info = await fs.stat(path.join(PRESET_VOICES_DIR, preset.file));
      if (info.isFile() && info.size > 44) available.push(preset);
    } catch {
      // A missing preset file is skipped rather than shown as a broken option.
    }
  }
  return available;
}

export async function listAllVoices(): Promise<{
  voices: string[];
  presets: VoicePreset[];
  custom: string[];
}> {
  const [presets, uploaded] = await Promise.all([listPresetVoices(), listUploadedVoices()]);
  const presetFiles = new Set(presets.map((preset) => preset.file));
  const custom = uploaded.filter((file) => !presetFiles.has(file));
  return {
    voices: [...presets.map((preset) => preset.file), ...custom],
    presets,
    custom
  };
}

/**
 * Resolve a voice filename to an absolute on-disk path. Uploaded voices in
 * data/voices take precedence over a built-in preset with the same filename.
 */
export async function resolveVoiceFile(name: string): Promise<string | null> {
  if (!isSafeVoiceFile(name)) return null;
  for (const dir of [VOICES_DIR, PRESET_VOICES_DIR]) {
    const candidate = path.join(dir, name);
    try {
      const info = await fs.stat(candidate);
      if (info.isFile()) return candidate;
    } catch {
      // Try the next location.
    }
  }
  return null;
}
