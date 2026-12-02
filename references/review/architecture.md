# Architecture checklist (reviewer reference)
Read when the diff adds modules, public APIs, data models, dependencies, or crosses layers.
Context: read the neighbouring modules and one or two existing examples of the pattern the change
should follow (same folder, same kind of file). Targeted reads only, no whole-repo scans.

## Fits the codebase
- Follows the existing pattern for this kind of thing (routes, handlers, stores, components, jobs,
  migrations, error handling, config, logging). A new pattern needs a reason the old one couldn't serve.
- Lives where similar code lives. Naming and file layout match the neighbours.
- Respects layering: UI doesn't talk to the database directly, domain code doesn't import framework/
  transport details, lower layers don't import higher ones. No new import cycles.

## Reuse and duplication
- Doesn't re-implement an existing helper, util, hook, component or service (search the obvious
  names in the neighbouring modules / shared folders). Fix: call the existing one.
- Copy-pasted blocks inside the diff that should be one function.
- Doesn't add a dependency for something the stdlib or an existing dependency already does.

## Boundaries and coupling
- Each new module/function has one clear job. No god objects or "utils" grab bags.
- Dependencies point one way. Modules talk through their public interface, not internals or globals.
- Shared mutable state, singletons and hidden side effects are avoided or clearly owned.
- Config, secrets and environment access stay at the edges, passed in rather than read deep inside.

## Public API and data shape
- New or changed public APIs (exports, endpoints, events, CLI flags, schemas) are minimal, consistently
  named, and hard to misuse. Breaking changes are intentional, called out, and migrated.
- Data model changes have a migration and handle existing data. Types/schemas are the single source
  of truth, not duplicated by hand.
- Errors: a consistent strategy with the rest of the codebase (throw vs return, error types, status codes).

## Simplicity
- No speculative abstraction: interfaces with one implementation, options nobody uses, layers that only
  forward calls. Three similar lines beat a premature framework.
- Dead code, unwired code and leftovers from earlier attempts are removed.

## Report
Point at the existing pattern, e.g. `api/new.ts:1: fetches with raw fetch(); the rest of api/ uses
client.ts (retries, auth). Fix: use client.get().` Structural problems that will spread are
`[required]`; local tidy-ups are `[optional]`.
