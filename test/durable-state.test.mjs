// State v2.1 through the engine: blank's own State code, driven by a scripted model, over Durable's transcript.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import { createRegistry, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { INDEX_KIND } from '../engine/state.mjs';
import { call, fauxAssistantMessage, flat, home, idIn, lastResult, scripted, session } from './durable-helper.mjs';

// The command never spells its own output, so the output's absence from a request means the result itself left.
const BIG = 'BIG-OUTPUT-' + 'x'.repeat(400);
const PRINT_BIG = `printf 'BIG-%s-' OUTPUT; head -c 400 /dev/zero | tr '\\0' x`;

test('release a tool result, shelve a whole turn, retrieve it, drop it to zero; history and the system prompt stay whole', async () => {
  const base = home(), { faux, models, model } = scripted();
  const saw = {};
  const note = name => c => { saw[name] = flat(c); saw[name + ':result'] = lastResult(c); };
  try {
    const t = session(base, { models, model });

    // Turn 1: a big tool output and an answer.
    faux.setResponses([call('bash', { command: PRINT_BIG }), fauxAssistantMessage('ANSWER-ONE')]);
    await t.turn('FIRST-PROMPT');

    // Turn 2: find the big output, release it with a note; the very next request already carries the receipt.
    let bashId;
    faux.setResponses([
      c => { note('t2 start')(c); return call('context_inspect', { view: 'releasable' }); },
      c => {
        note('releasable')(c);
        bashId = idIn(lastResult(c), / bash .*can release/);
        return call('context_release', { ids: [bashId], note: 'big printf output' });
      },
      c => { note('after tool release')(c); return call('context_retrieve', { id: bashId, limit: 40 }); },
      c => { note('retrieved result')(c); return call('context_inspect', { view: 'largest' }); },
      c => { note('largest')(c); return call('context_inspect', { view: 'recent', limit: 3 }); },
      c => { note('recent')(c); return fauxAssistantMessage('ANSWER-TWO'); },
    ]);
    const two = await t.turn('SECOND-PROMPT');
    assert.equal(two.at(-1).reason, 'done');
    assert.match(saw['t2 start'], /\[State before prompt: ~\d+\/128000 tokens · 1 active turns · 0 indexed\]/);
    assert.ok(saw['t2 start'].includes(BIG));
    assert.ok(bashId, `a releasable bash result is listed:\n${saw['releasable:result']}`);
    assert.ok(!saw['releasable:result'].includes('pi.system') && !/ system /.test(saw['releasable:result']));
    assert.ok(!saw['after tool release'].includes(BIG), 'the output left the context within the same run');
    assert.ok(saw['after tool release'].includes(`[Released: context_retrieve ${bashId} · bash`));
    assert.ok(saw['after tool release'].includes('big printf output'));
    assert.match(saw['retrieved result:result'], new RegExp(`^Original ${bashId} · bash · 0:40/\\d+ · next offset 40\\nBIG-OUTPUT-x+$`));
    assert.match(saw['largest:result'], new RegExp(`\\b${bashId}\\b.* bash ~\\d+ released→${bashId} · big printf output`));
    assert.equal(saw['recent:result'].split('\n').length, 5);

    // Turn 3: shelve turn 1 as a whole, then bring its transcript back.
    let firstTurn;
    faux.setResponses([
      () => call('context_inspect', { view: 'turns' }),
      c => {
        note('turns')(c);
        firstTurn = idIn(lastResult(c), /can release/);
        return call('context_release', { ids: [firstTurn], note: 'first task done' });
      },
      c => { note('after shelve')(c); return call('context_retrieve', { id: firstTurn }); },
      c => { note('retrieved turn')(c); return call('context_inspect', { view: 'released', excerpts: true }); },
      c => { note('released')(c); return fauxAssistantMessage('ANSWER-THREE'); },
    ]);
    await t.turn('THIRD-PROMPT');
    assert.ok(firstTurn, `turn 1 can be released:\n${saw['turns:result']}`);
    assert.match(saw['turns:result'], /^.*#?u?3\b.* current/m);
    for (const gone of ['FIRST-PROMPT', 'ANSWER-ONE', 'head -c 400']) assert.ok(!saw['after shelve'].includes(gone), `${gone} left the context`);
    assert.ok(saw['after shelve'].includes(`[Released: context_retrieve ${firstTurn} · turn`));
    assert.ok(saw['after shelve'].includes(`[Shelved — context_retrieve ${firstTurn}]`));
    assert.ok(saw['after shelve'].includes('SECOND-PROMPT') && saw['after shelve'].includes('TEST-INSTRUCTIONS'));
    assert.match(saw['retrieved turn:result'], /Original turn \S+ \(#u1 · first task done\)/);
    assert.ok(saw['retrieved turn:result'].includes('USER:\nFIRST-PROMPT') && saw['retrieved turn:result'].includes('ASSISTANT:\nANSWER-ONE'));
    assert.match(saw['released:result'], new RegExp(`\\b${firstTurn}\\b.* turn#u1 ~\\d+ turn · shelved · first task done.*past input: "FIRST-PROMPT`));

    // Turn 4: drop the shelved turn to zero tokens; its index card remains and it is still retrievable.
    faux.setResponses([
      () => call('context_release', { ids: [firstTurn], drop: true }),
      c => { note('after drop')(c); return call('context_inspect', { view: 'released' }); },
      c => { note('released after drop')(c); return call('context_retrieve', { id: firstTurn, limit: 60 }); },
      c => { note('retrieved dropped')(c); return fauxAssistantMessage('ANSWER-FOUR'); },
    ]);
    await t.turn('FOURTH-PROMPT');
    assert.ok(!saw['after drop'].includes('[Shelved') && !saw['after drop'].includes(`context_retrieve ${firstTurn} · turn`), 'nothing of the turn is left');
    assert.match(saw['released after drop:result'], new RegExp(`\\b${firstTurn}\\b.* turn#u1 ~\\d+ turn · dropped · first task done`));
    assert.ok(saw['retrieved dropped:result'].includes('USER:\nFIRST-PROMPT'));

    // A release that cannot be done is refused with State's own words, and changes nothing.
    faux.setResponses([() => call('context_release', { ids: ['999999'] }), c => { note('refused')(c); return fauxAssistantMessage('ANSWER-FIVE'); }]);
    const five = await t.turn('FIFTH-PROMPT');
    assert.ok(five.some(e => e.type === 'tool.ended' && e.status === 'error'));
    assert.match(saw['refused:result'], /not a releasable tool result or completed turn here/);
    await t.close();

    // After a reopen the releases still hold, from storage alone.
    faux.setResponses([c => { note('reopened')(c); return fauxAssistantMessage('ANSWER-SIX'); }]);
    const again = session(base, { models, model, resume: t.stored() });
    await again.turn('SIXTH-PROMPT');
    await again.close();
    // (Turn 3 retrieved the turn's transcript on purpose; that result is the only place its words remain.)
    assert.ok(!saw['reopened'].includes('"text":"FIRST-PROMPT"') && !saw['reopened'].includes(BIG));
    assert.ok(saw['reopened'].includes('SECOND-PROMPT') && saw['reopened'].includes('TEST-INSTRUCTIONS'));
    // Turn 1 is dropped, so four turns are active before the sixth prompt, and one index card remembers it.
    assert.equal([...saw['reopened'].matchAll(/\d+ active turns · \d+ indexed/g)].at(-1)[0], '4 active turns · 1 indexed');

    // Raw history: every original is still stored; each release is one entry holding its cards and its edits;
    // no edit ever targets a system entry.
    const harness = await Harness.open(await openNodeSqliteStorage(join(base.root, 'pi-durable', 'blank.sqlite')), { models, registry: createRegistry() }, ctx);
    const root = await harness.conversation(Number(t.stored().split(':')[1]), ctx);
    const all = (await root.entries({ order: 'ascending' }, 500, undefined, ctx)).items;
    await harness.close(ctx);
    const raw = JSON.stringify(all.map(e => e.model ?? null));
    for (const kept of ['FIRST-PROMPT', BIG, 'ANSWER-ONE']) assert.ok(raw.includes(kept), `${kept.slice(0, 12)} is still in storage`);
    const releases = all.filter(e => e.kind === INDEX_KIND);
    assert.equal(releases.length, 3);
    assert.deepEqual(releases.map(e => e.data.cards.length), [0, 1, 1]);
    assert.deepEqual(releases[1].data.cards[0].note, 'first task done');
    assert.equal(String(releases[1].data.cards[0].id), firstTurn);
    assert.ok(releases.every(e => e.edits.length && !e.model));
    const kind = new Map(all.map(e => [e.id, e.kind]));
    const targets = releases.flatMap(e => e.edits.map(x => kind.get(x.target)));
    assert.ok(targets.every(k => ['pi.user', 'pi.assistant', 'pi.tool-result'].includes(k)), targets.join(' '));
    assert.ok(all.some(e => e.kind === 'pi.system'));
    assert.deepEqual(releases[2].edits.map(x => x.action), ['omit', 'omit'], 'a drop omits the two receipts a shelve left');
  } finally { base.done(); }
});

test('two releases in one round never edit the same entry twice', async () => {
  const base = home(), { faux, models, model } = scripted();
  try {
    const t = session(base, { models, model });
    faux.setResponses([call('bash', { command: "printf 'AA%s' AA" }), fauxAssistantMessage('ONE')]);
    await t.turn('FIRST');
    let id, after;
    faux.setResponses([
      () => call('context_inspect', { view: 'releasable' }),
      c => {
        id = idIn(lastResult(c), / bash .*can release/);
        return fauxAssistantMessage([call('context_release', { ids: [id] }).content.at(-1), call('context_release', { ids: [id] }).content.at(-1)], { stopReason: 'toolUse' });
      },
      c => { after = flat(c); return fauxAssistantMessage('TWO'); },
    ]);
    await t.turn('SECOND');
    await t.close();
    assert.ok(!after.includes('AAAA'));
    const harness = await Harness.open(await openNodeSqliteStorage(join(base.root, 'pi-durable', 'blank.sqlite')), { models, registry: createRegistry() }, ctx);
    const all = (await (await harness.conversation(Number(t.stored().split(':')[1]), ctx)).entries({ order: 'ascending' }, 500, undefined, ctx)).items;
    await harness.close(ctx);
    const edits = all.filter(e => e.kind === INDEX_KIND).flatMap(e => e.edits.map(x => `d:${x.target}`));
    assert.deepEqual(edits, [id]);
  } finally { base.done(); }
});
