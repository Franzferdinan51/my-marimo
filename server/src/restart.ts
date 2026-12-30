import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DATA_DIR } from './config.js';

/**
 * Restart the local My Marimo server from inside a running process.
 * A detached helper waits briefly for this process to exit and then starts the
 * same entry point with the same environment and working directory, appending
 * output to data/server.log. Returns the scheduled restart description.
 */
export function scheduleSelfRestart(): { entry: string; logPath: string } {
  const distEntry = fileURLToPath(new URL('./index.js', import.meta.url));
  const entry = fs.existsSync(distEntry) ? distEntry : path.resolve(process.argv[1] || '');
  if (!entry || !fs.existsSync(entry)) {
    throw new Error('Could not locate the server entry point for restart.');
  }
  const logPath = path.join(DATA_DIR, 'server.log');
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  const args = [...process.execArgv, entry];
  const cwd = process.cwd();
  const helperCode = `
const { spawn } = require('child_process');
const fs = require('fs');
const log = fs.openSync(${JSON.stringify(logPath)}, 'a');
const args = ${JSON.stringify(args)};
setTimeout(() => {
  const child = spawn(process.execPath, args, {
    cwd: ${JSON.stringify(cwd)},
    env: process.env,
    detached: true,
    stdio: ['ignore', log, log],
    windowsHide: true
  });
  child.unref();
}, 3000);
`;
  const helper = spawn(process.execPath, ['-e', helperCode], {
    cwd,
    env: process.env,
    detached: true,
    stdio: 'ignore',
    windowsHide: true
  });
  helper.unref();
  setTimeout(() => process.exit(0), 900);
  return { entry, logPath };
}
