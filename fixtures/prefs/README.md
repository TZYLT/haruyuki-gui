# Preferences corpus

Small, committed inputs for the local preferences store
(`packages/core/src/layout/prefs-store.ts`). The store's round trip and its
corruption path have unit tests, but those build their input in the test; these
files pin the states a reader can open and the gate can assert.

| File | State | What the gate asserts |
|---|---|---|
| `valid.json` | readable, every value known to this build | the value loads; a mutation is on disk after `close()` |
| `unknown-key.json` | readable, one value key this build does not own | the unknown key loads and survives a write (the namespace is explicitly open) |
| `corrupt.json` | deliberately truncated, not JSON | the bytes are copied aside intact, the store serves an empty namespace, and it stays writable |

The gate is the `fixtures` segment (`node scripts/check-fixtures.mjs`); the
checks themselves live in `scripts/lib/fixture-assets.mjs`. Each file is copied
to a temporary directory before the store touches it, so this directory is only
ever read - a corpus that the subject of the test could rewrite is not a corpus.

`corrupt.json` is expected to be unreadable. Do not "fix" it: a parseable file
there would make the corruption assertion pass for the wrong reason.
