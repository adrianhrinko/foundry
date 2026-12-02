// The crew's own GitHub identity: a GitHub App on the user's account. No dependencies.
// ~/.foundry/github-app/app.json  {id, slug, owner, html_url}     (written by `github-app setup`)
// ~/.foundry/github-app/key.pem   private key, mode 600           (never printed)
// ~/.foundry/github-app/tokens/   repo-scoped installation tokens, mode 600, reused until 5 min before expiry
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fail, foundryHome } from './common.mjs';

export const appDir = () => path.join(foundryHome(), 'github-app');
export const appConfig = () => { try { return JSON.parse(fs.readFileSync(path.join(appDir(), 'app.json'), 'utf8')); } catch { return null; } };
export const botLogin = () => (appConfig() ? `${appConfig().slug}[bot]` : null);

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function jwt() {
  const app = appConfig() || fail('no GitHub App configured (github-app setup)');
  const key = fs.readFileSync(path.join(appDir(), 'key.pem'), 'utf8');
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: String(app.id) }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key);
  return `${head}.${body}.${b64url(sig)}`;
}

async function api(method, url, { auth, body } = {}) {
  const r = await fetch(`https://api.github.com${url}`, {
    method,
    headers: { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'foundry', ...(auth ? { Authorization: auth } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json = null; try { json = JSON.parse(text); } catch {}
  if (!r.ok) fail(`GitHub ${method} ${url}: ${r.status} ${json?.message || text.slice(0, 200)}`);
  return json;
}

// owner/repo of a checkout's origin (github.com only).
export function repoOf(cwd) {
  let url;
  try { url = execFileSync('git', ['remote', 'get-url', 'origin'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return null; }
  const m = url.match(/github\.com[:/]([^/]+)\/(.+?)(?:\.git)?$/);
  return m ? `${m[1]}/${m[2]}` : null;
}

export async function token(repo) {
  if (!repo) fail('not a GitHub repo (no github.com origin)');
  const dir = path.join(appDir(), 'tokens');
  const file = path.join(dir, `${repo.replace('/', '__')}.json`);
  try {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Date.parse(c.expires_at) - Date.now() > 5 * 60 * 1000) return c.token;
  } catch {}
  const auth = `Bearer ${jwt()}`;
  const inst = await api('GET', `/repos/${repo}/installation`, { auth }).catch(() =>
    fail(`the app isn't installed on ${repo}: run github-app install`));
  const name = repo.split('/')[1];
  const t = await api('POST', `/app/installations/${inst.id}/access_tokens`, { auth, body: { repositories: [name] } });
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ token: t.token, expires_at: t.expires_at }), { mode: 0o600 });
  return t.token;
}

// Manifest flow: exchange the one-time code GitHub hands back for the app's id and private key.
export async function convertManifest(code) {
  const app = await api('POST', `/app-manifests/${code}/conversions`);
  fs.mkdirSync(appDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(appDir(), 'key.pem'), app.pem, { mode: 0o600 });
  const cfg = { id: app.id, slug: app.slug, owner: app.owner?.login, html_url: app.html_url, created: new Date().toISOString() };
  fs.writeFileSync(path.join(appDir(), 'app.json'), JSON.stringify(cfg, null, 2), { mode: 0o600 });
  return cfg;
}

// The bot's public GitHub user id, for its commit identity (<id>+<slug>[bot]@users.noreply.github.com). Cached in app.json.
export async function botUser() {
  const app = appConfig() || fail('no GitHub App configured');
  if (app.bot_id) return { login: `${app.slug}[bot]`, id: app.bot_id };
  const u = await api('GET', `/users/${encodeURIComponent(`${app.slug}[bot]`)}`);
  fs.writeFileSync(path.join(appDir(), 'app.json'), JSON.stringify({ ...app, bot_id: u.id }, null, 2), { mode: 0o600 });
  return { login: u.login, id: u.id };
}

export async function installations() {
  return api('GET', '/app/installations', { auth: `Bearer ${jwt()}` });
}
