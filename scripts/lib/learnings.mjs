// learnings.md: one `- ` entry per lesson. An entry may start with a scope tag, `- [paths: glob, glob] **What** …`;
// untagged entries apply everywhere. Jobs get only the entries for the files they touch (scripts/job).
import { globToRegExp } from './policy.mjs';

const TAG = /^- \[paths:\s*([^\]]*)\]/;

// Split into the text before the first entry and the entries (an entry runs until the next `- ` line).
export function parseLearnings(text) {
  const head = [], entries = [];
  for (const line of text.split('\n')) {
    if (line.startsWith('- ')) {
      const m = line.match(TAG);
      entries.push({ paths: m ? m[1].split(',').map((s) => s.trim()).filter(Boolean) : [], lines: [line] });
    } else if (entries.length) entries.at(-1).lines.push(line);
    else head.push(line);
  }
  return { head, entries };
}

// A path matches a glob, or a plain directory glob ("src/auth") covers it. A contract scope may be a directory
// ("src/auth/"): it matches a glob for anything inside it.
const matches = (glob, file) => {
  const re = globToRegExp(glob);
  if (re.test(file) || file.startsWith(glob.replace(/\/?$/, '/'))) return true;
  return file.endsWith('/') && (re.test(`${file}x`) || glob.startsWith(file));
};

// files null or empty: everything (a plan or research job has no files yet). Returns { text, kept, total }.
export function filterLearnings(text, files) {
  const { head, entries } = parseLearnings(text);
  const keep = !files?.length ? entries : entries.filter((e) => !e.paths.length || e.paths.some((g) => files.some((f) => matches(g, f))));
  const body = keep.map((e) => e.lines.join('\n').replace(/\n+$/, '')).join('\n');
  return { text: `${head.join('\n').replace(/\n+$/, '')}\n\n${body}\n`.replace(/^\n+/, ''), kept: keep.length, total: entries.length };
}
