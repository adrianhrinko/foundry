# Performance checklist (reviewer reference)
Read when the diff touches queries, loops over data, network calls, rendering, or code on a hot path.
Flag only issues with a plausible real cost. Measured or obvious hot path: `[required]`; else `[optional]`.

## Data access
- N+1: a query, fetch or RPC inside a loop or per list item. Fix: batch (`IN`, join, dataloader, bulk API).
- Queries select only needed columns/fields and filter in the database, not in application code.
- New filters, sorts and joins on large tables have an index (or the diff adds one).
- Lists from storage or APIs are paginated / limited. No "load everything" on user-controlled sizes.
- Writes in a loop use a batch or a transaction; no transaction held open across network calls.

## Algorithms and unbounded work
- Nested loops over the same or growing collections (O(n²)) where a map/set lookup would do.
- Repeated work inside loops: regex compilation, parsing, sorting, copying, `JSON.stringify` per item.
- Unbounded growth: caches, arrays, maps, queues, listeners or retries with no limit or eviction.
- Work proportional to input size has a cap or a timeout when the input comes from users.

## I/O and concurrency
- Blocking I/O (sync file/network/crypto calls) on a request path, event loop or UI thread.
- Independent awaits run sequentially where they could run in parallel (and vice versa: unbounded
  parallelism that floods a service; needs a concurrency limit).
- Network calls have timeouts; retries have backoff and a maximum.
- Large payloads are streamed, not buffered whole into memory.

## Frontend and rendering
- Components re-render on every parent render: new object/array/function props each render, missing
  memoisation where the child is expensive, state stored too high up.
- Effects with missing or over-broad dependencies (fetch loops, re-subscribe each render).
- Long lists without virtualisation or pagination; layout thrash (read/write DOM in loops).
- Bundle: large new dependencies or whole-library imports for one function; no lazy loading for heavy,
  rarely used views. Images without sizes/compression.

## Caching
- Repeated identical expensive calls with no caching where results are stable.
- Caches have a key that includes everything the result depends on (user, locale, permissions),
  an invalidation story and a size/TTL bound. Cached data never leaks between users.

## Report
Name the cost and the scale, e.g. `orders.ts:88: one query per order in the list (N+1, 100 orders =
101 queries). Fix: load items with one IN query.` Don't flag micro-optimisations without a hot path.
