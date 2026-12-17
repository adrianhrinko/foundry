import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { notifyCommands, notifier } from '../lib/notify.mjs';
import { normalizeConfig } from '../lib/common.mjs';

test('[notify] is off by default and validated', () => {
  assert.deepEqual(normalizeConfig({}).notify, { desktop: false, command: '' });
  assert.equal(normalizeConfig({ notify: { desktop: true } }).notify.desktop, true);
  assert.throws(() => normalizeConfig({ notify: { desktop: 'yes' } }), /desktop must be true or false/);
  assert.throws(() => normalizeConfig({ notify: { command: 3 } }), /command must be a command string/);
});

test('commands: nothing when off; desktop per platform; your command gets the text in env', () => {
  assert.deepEqual(notifyCommands(normalizeConfig({}), 'p', 'hi'), []);
  const mac = notifyCommands({ notify: { desktop: true } }, 'p', 'say "hi"', 'darwin');
  assert.equal(mac[0][0], 'osascript');
  assert.match(mac[0][1][1], /display notification "say \\"hi\\"" with title "foundry · p"/);
  assert.deepEqual(notifyCommands({ notify: { desktop: true } }, 'p', 'hi', 'linux', () => true), [['notify-send', ['foundry · p', 'hi']]]);
  assert.deepEqual(notifyCommands({ notify: { desktop: true } }, 'p', 'hi', 'linux', () => false), []);
  assert.deepEqual(notifyCommands({ notify: { command: 'push.sh' } }, 'p', 'hi'), [['/bin/sh', ['-c', 'push.sh'], { FOUNDRY_MESSAGE: 'hi', FOUNDRY_PROJECT: 'p' }]]);
});

test('notifier: same text not repeated within 10 min; failures only logged', async () => {
  let t = 0; const calls = []; const logs = [];
  const spawn = (file, args, opts) => {
    calls.push(opts.env.FOUNDRY_MESSAGE);
    const p = new EventEmitter();
    queueMicrotask(() => p.emit('exit', 1));
    return p;
  };
  const n = notifier('p', () => ({ notify: { command: 'x' } }), (m) => logs.push(m), { spawn, now: () => t });
  assert.equal(n('a needs you'), 1);
  t = 9 * 60 * 1000; assert.equal(n('a needs you'), 0, 'repeat within 10 min');
  assert.equal(n('b needs you'), 1, 'other text goes out');
  t = 11 * 60 * 1000; assert.equal(n('a needs you'), 1, 'again after 10 min');
  assert.deepEqual(calls, ['a needs you', 'b needs you', 'a needs you']);
  const throws = notifier('p', () => ({ notify: { command: 'x' } }), (m) => logs.push(m), { spawn: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => throws('c'));
  await new Promise((r) => setTimeout(r, 5));
  assert.ok(logs.some((l) => /boom/.test(l)));
  assert.ok(logs.some((l) => /exited 1/.test(l)));
});
