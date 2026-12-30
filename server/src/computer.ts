import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DATA_DIR } from './config.js';
import type { UnifiedTool } from './tools.js';

const SCREENSHOT_DIR = path.join(DATA_DIR, 'screenshots');

function runProcess(
  command: string,
  args: string[],
  env: Record<string, string | undefined> = {}
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      windowsHide: true,
      env: { ...process.env, ...env }
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      if (stdout.length < 20_000) stdout += chunk.toString('utf8');
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 20_000) stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      resolvePromise({ code: null, stdout, stderr: `${stderr}${err.message}` });
    });
    child.on('close', (code) => resolvePromise({ code, stdout, stderr }));
  });
}

function winPowerShell(script: string, env: Record<string, string | undefined> = {}) {
  return runProcess('powershell.exe', ['-NoProfile', '-STA', '-Command', script], env);
}

async function windowsScreenshot(): Promise<string> {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const filename = `screen-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const outPath = path.join(SCREENSHOT_DIR, filename);
  const script = `Add-Type -AssemblyName System.Windows.Forms; Add-Type -AssemblyName System.Drawing; $b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; $bmp=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($bmp); $g.CopyFromScreen($b.Location,[System.Drawing.Point]::Empty,$b.Size); $bmp.Save($env:MARIMO_OUT,[System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose(); Write-Output ($b.Width.ToString() + "x" + $b.Height.ToString())`;
  const result = await winPowerShell(script, { MARIMO_OUT: outPath });
  if (result.code !== 0) {
    return `Error: screenshot failed. ${result.stderr || result.stdout}`.trim();
  }
  return `Screenshot saved to ${outPath} (${result.stdout.trim() || 'unknown size'}).`;
}

async function macScreenshot(): Promise<string> {
  await fs.mkdir(SCREENSHOT_DIR, { recursive: true });
  const filename = `screen-${new Date().toISOString().replace(/[:.]/g, '-')}.png`;
  const outPath = path.join(SCREENSHOT_DIR, filename);
  const result = await runProcess('screencapture', ['-x', '-t', 'png', outPath]);
  if (result.code !== 0) {
    return `Error: screenshot failed. ${result.stderr || result.stdout}`.trim();
  }
  return `Screenshot saved to ${outPath}.`;
}

async function listWindows(): Promise<string> {
  if (process.platform === 'win32') {
    const script = `Get-Process | Where-Object { $_.MainWindowTitle } | Select-Object Id,ProcessName,MainWindowTitle | ConvertTo-Json -Compress`;
    const result = await winPowerShell(script);
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return result.stdout.trim() || 'No visible windows.';
  }
  if (process.platform === 'darwin') {
    const script = `tell application "System Events" to get {name, unix id} of every process whose visible is true`;
    const result = await runProcess('osascript', ['-e', script]);
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return result.stdout.trim() || 'No visible applications.';
  }
  return 'Error: list_windows is supported on Windows and macOS only.';
}

async function launchApp(app: string, args?: string): Promise<string> {
  if (!app.trim()) return 'Error: "app" is required.';
  if (process.platform === 'win32') {
    const script = `Start-Process -FilePath $env:MARIMO_APP${args ? ' -ArgumentList $env:MARIMO_ARGS' : ''}; Write-Output "Launched"`;
    const result = await winPowerShell(script, { MARIMO_APP: app, MARIMO_ARGS: args });
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return `Launched ${app}${args ? ` ${args}` : ''}.`;
  }
  if (process.platform === 'darwin') {
    const result = await runProcess('open', ['-a', app, ...(args ? [args] : [])]);
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return `Launched ${app}.`;
  }
  return 'Error: launch is supported on Windows and macOS only.';
}

async function mouseAction(action: 'click' | 'move' | 'scroll', x: number, y: number, amount: number): Promise<string> {
  if (process.platform === 'win32') {
    const flags = action === 'scroll' ? '0x0800' : '0';
    const payload = action === 'scroll' ? String(Math.round(amount * 120)) : '0';
    const clickEvents =
      action === 'click'
        ? 'Start-Sleep -Milliseconds 80; [C]::mouse_event(2,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 50; [C]::mouse_event(4,0,0,0,[UIntPtr]::Zero);'
        : action === 'scroll'
          ? `[C]::mouse_event(${flags},0,0,${payload},[UIntPtr]::Zero);`
          : '';
    const script = `Add-Type @"
using System;
using System.Runtime.InteropServices;
public class C {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, uint dwData, UIntPtr dwExtraInfo);
}
"@; [C]::SetCursorPos([int]$env:MARIMO_X,[int]$env:MARIMO_Y) | Out-Null; ${clickEvents} Write-Output "ok"`;
    const result = await winPowerShell(script, { MARIMO_X: String(x), MARIMO_Y: String(y) });
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return `${action} at ${x},${y}${action === 'scroll' ? ` (${amount} ticks)` : ''}.`;
  }
  if (process.platform === 'darwin') {
    const script =
      action === 'click'
        ? `tell application "System Events" to click at {${x}, ${y}}`
        : `Error: this mouse action is Windows-first; use run_command for macOS automation`;
    if (script.startsWith('Error')) return script;
    const result = await runProcess('osascript', ['-e', script]);
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return `${action} at ${x},${y}.`;
  }
  return 'Error: mouse control is supported on Windows and macOS only.';
}

async function sendKeys(text: string, mode: 'type' | 'key'): Promise<string> {
  if (process.platform === 'win32') {
    if (mode === 'type') {
      const script = `Add-Type -AssemblyName System.Windows.Forms; Set-Clipboard -Value $env:MARIMO_TEXT; [System.Windows.Forms.SendKeys]::SendWait("^v"); Write-Output "ok"`;
      const result = await winPowerShell(script, { MARIMO_TEXT: text });
      if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
      return `Typed ${text.length} characters.`;
    }
    const script = `Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait($env:MARIMO_KEYS); Write-Output "ok"`;
    const result = await winPowerShell(script, { MARIMO_KEYS: text });
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return `Sent keys: ${text}`;
  }
  if (process.platform === 'darwin') {
    const escaped = text.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const script =
      mode === 'type'
        ? `tell application "System Events" to keystroke "${escaped}"`
        : `tell application "System Events" to keystroke "${escaped}"`;
    const result = await runProcess('osascript', ['-e', script]);
    if (result.code !== 0) return `Error: ${result.stderr || result.stdout}`.trim();
    return mode === 'type' ? `Typed ${text.length} characters.` : `Sent keys.`;
  }
  return 'Error: keyboard control is supported on Windows and macOS only.';
}

export function getComputerTools(): UnifiedTool[] {
  return [
    {
      name: 'computer_use',
      displayName: 'computer_use',
      description:
        'Control the local computer desktop: screenshot, list_windows, launch (app/URL), move, click, scroll, type (pastes text), key (SendKeys syntax, e.g. {ENTER} or ^s). Always requires approval; approval lasts only for the current run.',
      inputSchema: {
        type: 'object',
        properties: {
          action: {
            type: 'string',
            enum: ['screenshot', 'list_windows', 'launch', 'move', 'click', 'scroll', 'type', 'key']
          },
          x: { type: 'integer', description: 'Screen X coordinate for move/click/scroll.' },
          y: { type: 'integer', description: 'Screen Y coordinate for move/click/scroll.' },
          amount: { type: 'integer', description: 'Scroll ticks (positive up, negative down).' },
          text: { type: 'string', description: 'Text to type or SendKeys sequence for key.' },
          app: { type: 'string', description: 'Application path/name or URL for launch.' },
          args: { type: 'string', description: 'Optional launch arguments.' }
        },
        required: ['action'],
        additionalProperties: false
      },
      source: 'builtin',
      requireConfirm: false,
      approvalReason: 'Controlling the desktop always requires confirmation.',
      needsApproval: async () => true,
      execute: async (args: Record<string, unknown>) => {
        const action = typeof args.action === 'string' ? args.action : '';
        const x = typeof args.x === 'number' && Number.isFinite(args.x) ? Math.round(args.x) : 0;
        const y = typeof args.y === 'number' && Number.isFinite(args.y) ? Math.round(args.y) : 0;
        const amount =
          typeof args.amount === 'number' && Number.isFinite(args.amount) ? Math.round(args.amount) : 1;
        const text = typeof args.text === 'string' ? args.text : '';
        try {
          switch (action) {
            case 'screenshot':
              return process.platform === 'win32'
                ? await windowsScreenshot()
                : process.platform === 'darwin'
                  ? await macScreenshot()
                  : 'Error: screenshot is supported on Windows and macOS only.';
            case 'list_windows':
              return await listWindows();
            case 'launch':
              return await launchApp(
                typeof args.app === 'string' ? args.app : '',
                typeof args.args === 'string' ? args.args : undefined
              );
            case 'move':
            case 'click':
            case 'scroll':
              return await mouseAction(action, x, y, amount);
            case 'type':
            case 'key':
              if (!text) return `Error: "text" is required for ${action}.`;
              return await sendKeys(text, action);
            default:
              return 'Error: unknown action. Use screenshot, list_windows, launch, move, click, scroll, type, or key.';
          }
        } catch (err) {
          return `Error: ${err instanceof Error ? err.message : String(err)}`;
        }
      }
    }
  ];
}
