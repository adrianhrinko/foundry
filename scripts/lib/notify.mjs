// Tell you outside Herdr when you're needed ([notify] in .foundry.toml, off by default). Used by the dispatcher for its
// notify actions only. The same text isn't sent again within 10 min; failures are only logged, never fatal.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';

const REPEAT_MS = 10 * 60 * 1000;
const osa = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

// The commands to run for one message: [file, args, env] each. Pure, so it's testable.
export function notifyCommands(cfg, project, text, platform = process.platform, has = hasCommand) {
  const n = cfg.notify || {};
  const out = [];
  if (n.desktop) {
    if (platform === 'darwin') out.push(['osascript', ['-e', `display notification ${osa(text)} with title ${osa(`foundry · ${project}`)}`]]);
    else if (has('notify-send')) out.push(['notify-send', [`foundry · ${project}`, text]]);
  }
  if (n.command?.trim()) out.push(['/bin/sh', ['-c', n.command], { FOUNDRY_MESSAGE: text, FOUNDRY_PROJECT: project }]);
  return out;
}

function hasCommand(name) {
  return spawnSync('/bin/sh', ['-c', `command -v ${name}`], { stdio: 'ignore' }).status === 0;
}

// notifier(project, getCfg, log) → notify(text): runs notifyCommands, skipping repeats within 10 min.
export function notifier(project, getCfg, log, { spawn = nodeSpawn, now = Date.now, platform, has } = {}) {
  const sent = new Map();
  return (text) => {
    const t = now();
    if (t - (sent.get(text) ?? -Infinity) < REPEAT_MS) return 0;
    const cmds = notifyCommands(getCfg(), project, text, platform, has);
    if (!cmds.length) return 0;
    sent.set(text, t);
    for (const [file, args, env] of cmds) {
      try {
        const p = spawn(file, args, { stdio: 'ignore', env: { ...process.env, ...env } });
        p.on('error', (e) => log(`notify: ${file} failed: ${e.message}`, '✗'));
        p.on('exit', (code) => { if (code) log(`notify: ${file} exited ${code}`, '✗'); });
      } catch (e) { log(`notify: ${file} failed: ${e.message}`, '✗'); }
    }
    return cmds.length;
  };
}
