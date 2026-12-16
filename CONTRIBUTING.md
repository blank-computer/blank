# Contributing

blank stays small on purpose: an agent working in it should be able to read all of it. When something is
fragile, take a part away before adding one.

- Run it from your checkout: `npm install`, then `node server.mjs`, and open the address with the secret in
  `~/.blank/secret`: `http://127.0.0.1:5070/#<secret>`. `BLANK_HOME` and `BLANK_PORT` run a second
  one beside your own.
- Test: `npm test`. No harness is needed: adapters are replayed against recorded streams in
  `test/fixtures/`. Record new ones with `BLANK_RECORD_DIR` and clean them with `tools/sanitize.mjs`; never commit
  your own paths, ids or conversations.
- A harness update that breaks an adapter: fix the adapter, add a fixture of the new stream, keep the old one passing.
- One change per pull request, with a message a person can read. Say how you checked it, the way someone using it
  would see it.
- Nothing personal in the code: your own apps, prompts and settings belong in your data folder.
