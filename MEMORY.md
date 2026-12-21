# Memory: what recall can and cannot vouch for

Memory is the logs: `threads/*/log.jsonl` and `record/*/log.jsonl` under `~/.blank/`, verbatim.
`memory.mjs` searches them through a disposable index (`cache/search.sqlite`); `search.mjs` and the
`memory_search` tool are the two ways in. This page is the audit of what a hit proves.

## Who a row is from

Every hit names its source from the event itself, never from what the text claims:

| label | source |
| --- | --- |
| `person`, `answer` | the person's own prompt or answer |
| `agent` | this thread's own agent |
| `worker` | a sub-agent inside a turn (a message carrying `parent`) |
| `from parent <id>`, `from thread <id>` | another thread's agent, by sender ID (older logs: server header) |
| `sent` | link to a receiving thread and the sequence number of its prompt |
| `from agent` | any other machine-written prompt (schedules, restarts, older child threads, a harness's own summary in an imported session) |
| `shown` | a file or address actually shown; a file merely mentioned is not one |
| `asked` | a question put to the person |

A thread started by another thread reads `threads/<id> (child of <parent>)` wherever it appears, and
reading a thread lists its `children:`. The link comes from the child's `meta.json`.

A turn opened by the person or by another thread carries, after `→`, this thread's own agent's last
words in it. Any other row carries the person's next words after `→`, so a search can match an agent's
row through what the person said next; the label still says whose row it is.

## Checking it

    node tools/recall-check.mjs [--root <home>] [--sample <n>] [--words <n>] [--json] [--misses]

Offline and the same every run: no model, no network, nothing written to the home it reads (the index
is built in a temp folder over symlinks). It prints counts, never words.

- **recall**: an even spread of what the person said, each searched by its own longest words. Found
  at 1, 5, 20; and whether the hit is labeled `person`.
- **delegation**: each child thread's first task, searched by its own words. Found, named as its
  parent's, and returned with the child's reply.
- **sources**: rows by label, and what cannot be traced.

`test/recall.test.mjs` runs the same checks on a synthetic home whose title, agent and sub-agent all
misstate what the person said.

## State regression workflow

When a handoff misses a decision, mark which earlier prompts the question should have surfaced **before** changing State. Use prompt sequence numbers from one log, not Pi entry IDs. Never commit personal cases.

```sh
node tools/state-eval.mjs capture NAME --thread ID --moment SEQ --targets SEQ,SEQ
node tools/state-eval.mjs check
node tools/state-eval.mjs report NAME
```

`capture` freezes one or two targets plus earlier distractors in a deterministic shuffle. Use `--pool SEQ,...` for a specific batch and `--seed N` for a different order. Cases under `$BLANK_HOME/eval-lab` store pointers and a digest. Source drift fails the replay. `check` exercises State's release, inspection and retrieval code on a simulated branch, never the live thread. `npm test` uses synthetic cases and a local provider fixture. Both are offline and test mechanics, not model judgment.

For an optional paired model experiment, preview privately first. Only run with approval to send those prompts and spend quota:

```sh
node tools/state-eval.mjs preview NAME
node tools/state-eval.mjs run NAME --model PROVIDER/ID --send
```

Two tool-free sessions see the same question and shuffled pool with either a 36-character cue or State's actual excerpt. `--baseline blind` substitutes a shared label (negative control); `--baseline full` gives all text upfront. Each arm chooses IDs, opens its picks and answers. Local runs include replies, choices, timing, token use, prompt digest and State revision. No scheduled calls. Compare like cases, models and protocols; exclude incomplete pairs and keep historical pilots separate. Hits measure selection of designated evidence, not answer quality. Review answers independently.

## Limits

- **A delivery link is a pointer, not a backup.** The sender records the thread and prompt number
  after the receiver acknowledges it. A failed delivery, interrupted connection or older sender may
  leave no link. The receiver's prompt carries the sender ID; older agent prompts use their header
  when available. Headerless old tasks read `from agent`; the child's metadata still names the parent.
- **Strict matches are newest first, the person's before anyone's.** When more than the limit match
  every word, older rows and all non-person rows (delegated tasks among them) fall off the end.
  Adding words is the fix; `--words` shows how fast recall climbs.
- **Titles are not indexed and not shown in hits.** They are an agent's label, not evidence.
- **A shown path is where the file was.** Moved files can sometimes be resolved under
  `~/workbench` or `~/archive`. The audit counts recorded paths and local kept copies separately;
  an absent path doesn't mean the file was lost.
- **Tool steps, thinking and sub-agent tool calls are not indexed.** What a worker did is only
  recalled through what it or the agent then said.
- **Repeated text is not folded.** The same words imported twice are two hits.
- Rows written by a process still running older code keep older labels until that log next changes.
