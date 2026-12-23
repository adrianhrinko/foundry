// The board mod's graph layout and epic colours, run outside Herdr: the plain functions are taken from its main.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { epicColors as storeEpicColors } from '../lib/store.mjs';

const js = fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'mods', 'foundry-board', 'main.js'), 'utf8');
const { graphLayout, epicColors, NODE_W, NODE_H } = new Function(
  `${js.slice(js.indexOf('const EPIC_COLORS'), js.indexOf('// A running merge'))}; return { graphLayout, epicColors, NODE_W, NODE_H };`)();

const feat = (slug, after = [], extra = {}) => ({ slug, title: slug, state: 'idea', after, created: `2026-12-01T00:00:${String(slug.length).padStart(2, '0')}Z`, ...extra });
const board = (...fs) => ({ features: Object.fromEntries(fs.map((f) => [f.slug, f])) });

// Epic "core": a → b → c plus a → c (implied, so not drawn) and a → d → e → f with b → f (skips two columns);
// epic "ui": x → y, y also after c (across epics), and w linked to nothing; no epic: z linked to nothing.
const core = { epic: 'core' }, ui = { epic: 'ui' };
const b = board(feat('a', [], core), feat('b', ['a'], core), feat('c', ['b', 'a'], core), feat('d', ['a'], core), feat('e', ['d'], core),
  feat('f', ['e', 'b'], core), feat('x', [], ui), feat('y', ['x', 'c'], ui), feat('w', [], ui), feat('z'));

test('graph: one band per epic with every feature, linked or not; no epic last; implied arrows left out', () => {
  const g = graphLayout(b, false);
  assert.deepEqual(g.bands.map((x) => x.epic), ['core', 'ui', null]);
  assert.deepEqual(g.nodes.map((f) => f.slug).sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'w', 'x', 'y', 'z']);
  assert.equal(g.edges.length, 8);
  assert.ok(!g.edges.some((e) => e.to === 'c' && Math.abs(e.pts[0][0] - (g.pos.a.x + NODE_W)) < 1), 'a → c is implied by a → b → c');
  const band = (s) => g.bands.findIndex((x) => g.pos[s].y >= x.y && g.pos[s].y + NODE_H <= x.y + x.h);
  for (const s of ['a', 'b', 'c', 'd', 'e', 'f']) assert.equal(band(s), 0, `${s} in the core band`);
  for (const s of ['x', 'y', 'w']) assert.equal(band(s), 1, `${s} in the ui band`);
  assert.equal(band('z'), 2, 'z in the no-epic band');
  for (let i = 1; i < g.bands.length; i++) assert.ok(g.bands[i].y >= g.bands[i - 1].y + g.bands[i - 1].h, 'bands don\'t overlap');
  assert.ok(g.pos.y.x > g.pos.c.x, 'an arrow across epics still points right');
  assert.equal(g.pos.w.x, g.pos.z.x, 'unlinked features sit in the first column');
  assert.equal(g.pos.w.x, g.pos.a.x);
});

test('graph: no overlapping cards, no arrow behind a card, an arrow that skips columns gets a lane', () => {
  const g = graphLayout(b, false);
  const cards = g.nodes.map((f) => ({ slug: f.slug, ...g.pos[f.slug] }));
  for (const p of cards) for (const q of cards) {
    if (p.slug < q.slug) assert.ok(!(p.x < q.x + NODE_W && q.x < p.x + NODE_W && p.y < q.y + NODE_H && q.y < p.y + NODE_H), `${p.slug} overlaps ${q.slug}`);
  }
  for (const e of g.edges) {
    for (let i = 1; i < e.pts.length; i += 2) { // the curves between columns stay in the gap; check the straight lanes
      if (i + 1 >= e.pts.length) break;
      const [[x1, y], [x2]] = [e.pts[i], e.pts[i + 1]];
      for (const c of cards) assert.ok(!(x1 < c.x + NODE_W && c.x < x2 && y > c.y && y < c.y + NODE_H), `arrow to ${e.to} runs behind ${c.slug}`);
    }
  }
  const bf = g.edges.find((e) => e.to === 'f' && e.pts.length > 2);
  assert.ok(bf, 'b → f skips a column, so it runs through a lane slot');
});

test('graph: done features only on request', () => {
  const done = board(feat('p', [], { state: 'done' }), feat('q', ['p']), feat('r', ['q']));
  assert.deepEqual(graphLayout(done, false).nodes.map((f) => f.slug).sort(), ['q', 'r']);
  assert.deepEqual(graphLayout(done, true).nodes.map((f) => f.slug).sort(), ['p', 'q', 'r']);
});

test('epic colours: the mod picks them as the board script does; distinct while the palette lasts', () => {
  const eb = board(...'abcdefghij'.split('').map((c, i) => feat(`f${c}`, [], { epic: `epic-${c}`, created: `2026-12-01T00:00:0${i}Z` })));
  eb.epics = { 'epic-c': 5 };
  assert.deepEqual(epicColors(eb), storeEpicColors(eb));
  const cols = Object.values(epicColors(eb));
  assert.equal(new Set(cols).size, cols.length);
  assert.equal(epicColors(eb)['epic-c'], 5, 'a kept colour stays');
});
