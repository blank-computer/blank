// What blank may read, so that it knows the person without asking them. One list, and a page behind each line of it. In the
// way in it is one step, and at /connect it is there again, where anything can also be taken back.
import { h, icon } from '/bits.js';
import { marks } from '/marks.js';
import { called } from '/look.js';

export const PROVIDERS = { 'claude-code': 'Claude', anthropic: 'Claude', 'openai-codex': 'ChatGPT', openai: 'OpenAI', 'google-ai-ultra': 'Gemini', google: 'Gemini' };
const PERSONAL = 'https://console.cloud.google.com/auth/overview/personal', API = 'https://console.cloud.google.com/apis/library/gmail.googleapis.com';
const draw = (d, more = '') => { const it = h('span.sign'); it.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/>${more}</svg>`; return it; };
const SIGN = {
  gmail: () => draw('M3.5 6.5h17v12h-17zM4 7l8 6.5L20 7'),
  chats: () => draw('M4 5h12v8H9l-3.5 3v-3H4zM18.5 9H20v8h-1.5v3L15 17h-4'),
  work: () => draw('M3.5 6h6l2 2.5h9V19h-17z'),
};
const FAILED = {
  denied: 'You said no at Google. Nothing was connected.', scope: 'Google didn’t allow reading. Try again, and tick the box for reading Gmail.', api: 'The Gmail API is still off in your Google project. Turn it on, then try again.',
  client: 'Google doesn’t know that file. Download it again.', stale: 'That sign-in was too old. Try again.', ended: 'Google ended the sign-in. Sign in again.', unreachable: 'Google can’t be reached. Is this computer online?', down: 'Google had a fault. Try again in a moment.',
};
const number = n => n.toLocaleString('en');
const list = names => names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names.at(-1);

export async function connect({ card, face, over, forth, named, dock, state, get, post, reader, settled, done, at }) {
  let now = null, shown = 0;
  const fresh = async () => { const it = await get('/onboarding/connect').catch(() => null); if (it?.ok) { now = it; if (it.chats.yes || it.gmail.connected) settled(); } return it?.ok; };
  // A page that was left does not draw over the one that came after it.
  const page = () => { dock.replaceChildren(); return ++shown; };
  const scene = (of, ...kids) => { const it = h('div.scene.reads', null, kids); it.dataset.of = of; return it; };
  const send = (what, it) => post(`/onboarding/connect/${what}`, it).catch(() => ({ status: 0 }));
  const missed = () => h('p.small.wrong', { role: 'alert' }, `${called()} didn’t answer. Try again.`);
  const reads = () => now.reader ?? reader();
  const who = () => { const { key, name } = reads(); return PROVIDERS[key.slice(0, key.indexOf('/'))] ?? name ?? 'Your AI'; };

  /* The list. */
  async function hub() {
    const mine = page();
    if (!await fresh() && !now) return face(named(), h('h1', { tabindex: -1 }, `${called()} doesn’t answer.`), h('p', null, 'Is it still running, and are you connected?'), h('div.does', null, h('button.do', { onclick: hub }, 'Look again'), h('button.quiet', { onclick: () => done() }, 'Not now')));
    if (mine !== shown) return;
    const { gmail, chats, folders } = now, on = folders.filter(f => f.on);
    const row = (id, title, said, yes, open) => h('button.line', { onclick: open, 'data-on': String(yes) }, SIGN[id](), h('span', null, h('b', null, title), h('small', null, said)), yes ? h('i.on', { role: 'img', 'aria-label': 'Connected' }) : icon('open', 16));
    const any = gmail.connected || chats.yes || on.length;
    face(scene('list ' + JSON.stringify([gmail, chats, on]), h('div.lines', null,
      row('gmail', 'Gmail', gmail.connected ? gmail.problem ? 'Can’t be read now'  : gmail.practice ? 'A practice mailbox, invented' : gmail.who : 'The people and plans in your mail', gmail.connected && !gmail.problem, mail),
      chats.count > 0 && row('chats', 'Past AI chats', chats.yes ? `${number(chats.count - chats.out)} chats` : `${number(chats.count)} on this computer`, chats.yes, past),
      row('work', 'Your work', on.length ? list(on.map(f => f.name.split('/').at(-1))) : 'The folders you work in', on.length > 0, work))),
      h('h1', { tabindex: -1 }, 'What would you like to connect?'), h('p', null, 'So it knows you without asking. It only reads.'),
      h('div.does', null, h(any || state.ready ? 'button.do' : 'button.quiet', { onclick: () => done() }, state.ready ? `Back to ${called()}` : any ? 'Go on' : 'Not now')));
  }
  const back = (word = 'Not now') => h('button.quiet', { onclick: hub }, word);

  /* Gmail. Signing in happens at Google, in a tab of its own, and this page sees by itself when it is done. */
  async function mail(wrong) {
    const mine = page(), { gmail, here } = now, picture = scene('gmail', h('div.big', null, SIGN.gmail()));
    if (gmail.connected && !gmail.problem) return face(picture, h('h1', { tabindex: -1 }, 'Gmail is connected.'), h('p', null, h('b', null, gmail.who), gmail.practice && ', an invented mailbox', '. It is only read, never changed, and nothing is sent.'),
      h('div.does', null, back('Back'), h('button.quiet', { async onclick() { await send('gmail', { do: 'forget' }); hub(); } }, 'Disconnect')), h('p.small', null, 'What was already understood stays, until you say to forget it.'));
    if (!here) return face(picture, h('h1', { tabindex: -1 }, 'On your computer.'), h('p', null, `Google only signs you in on the computer ${called()} runs on. Open it there and say “connect my mail”.`), h('div.does', null, back('Back')));
    if (!gmail.ready) return project();
    const said = await send('gmail', { do: 'begin' });
    if (mine !== shown) return;
    const code = typeof wrong === 'string' ? wrong : gmail.problem ?? said.error, waits = h('p.waits', { role: 'status', hidden: true }, h('i'), 'This page goes on by itself.');
    face(picture, h('h1', { tabindex: -1 }, 'Let it read your mail.'), h('p', null, `${who()} reads your last four months, to learn who and what matters to you. It can’t send, change or delete anything.`),
      gmail.practice && h('p.small', null, 'This is a test copy. The mailbox is invented.'), code && h('p.small.wrong', { role: 'alert' }, FAILED[code] ?? FAILED.down), waits,
      h('div.does', null, said.url ? h('a.do', { href: said.url, target: '_blank', rel: 'noopener', onclick: () => { waits.hidden = false; } }, 'Sign in with Google', icon('open', 14)) : h('button.do', { onclick: () => mail() }, 'Try again'), back()),
      !gmail.practice && h('button.quiet.least', { onclick: project }, 'Use another Google key'));
    const began = Date.now();
    while (mine === shown) {
      await new Promise(done => setTimeout(done, 1500));
      if (mine !== shown || document.hidden) continue;
      await fresh();
      if (mine !== shown) return;
      if (now.gmail.connected && !now.gmail.problem) return hub();
      // The address to sign in at works for ten minutes.
      if (now.failed || Date.now() - began > 480_000) return mail(now.failed ?? undefined);
    }
  }
  // Google lets nobody sign in without a project of somebody's own. Its file is given here, once.
  function project() {
    const pick = h('input', { type: 'file', accept: '.json,application/json', hidden: true, async onchange() {
      let client = null;
      try { client = JSON.parse(await pick.files[0].text()); } catch {}
      const said = await send('gmail', { do: 'client', client });
      if (!said.ok) { wrong.hidden = false; pick.value = ''; wrong.scrollIntoView({ block: 'nearest' }); return; }
      await fresh(); forth(); mail();
    } }), wrong = h('p.small.wrong', { role: 'alert', hidden: true }, 'That is not the file. It is called client_secret… and ends in .json, from a Desktop app.');
    const out = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);
    over(h('h2', { tabindex: -1 }, 'Google wants a key first'), h('div.fill', null, h('p', null, 'Once, and it is yours. Use the Google account your mail is in.'),
      h('ol.steps', null, h('li', null, out(PERSONAL, 'Open this page at Google'), '. Choose ', h('b', null, 'Desktop app'), ', agree, and press Continue.'), h('li', null, 'Press ', h('b', null, 'Download JSON'), '.'), h('li', null, out(API, 'Turn on the Gmail API'), ' in the same project.'), h('li', null, 'Give the file here.')), wrong, pick),
      h('div.foot', null, h('button.do', { onclick: () => pick.click() }, 'Choose the file'), h('button.quiet', { onclick: forth }, 'Not now')));
  }

  /* Past chats: one yes for all of them, for the AI that is named here. */
  const leave = new Set();
  function past(failed) {
    page();
    const { chats } = now, name = who(), out = chats.yes ? chats.out : leave.size;
    const picture = scene('chats ' + chats.apps.length, h('div.apps', null, chats.apps.map(app => h('span', null, mark(app.id), h('small', null, app.name)))));
    if (chats.yes) return face(picture, h('h1', { tabindex: -1 }, `${name} reads your past chats.`), h('p', null, `${number(chats.count - chats.out)} chats, newest first, in the background. The originals stay as they are.`),
      h('div.does', null, back('Back'), h('button.quiet', { async onclick(e) { e.target.textContent = 'Stopping…'; await send('chats', { yes: false }); hub(); } }, 'Stop, and delete the copies')), h('p.small', null, 'What was already understood stays, until you say to forget it.'));
    face(picture, h('h1', { tabindex: -1 }, `May ${name} read your past chats?`),
      h('p', null, h('b', null, `${number(chats.count - out)} chats`), ` with ${list(chats.apps.map(a => a.name))} are on this computer. They are copied, and ${name} reads them, newest first.`), failed === true && missed(),
      h('div.does', null, h('button.do', { async onclick(e) { e.target.disabled = true; const said = await send('chats', { yes: true, out: [...leave], model: reads().key }); if (!said.ok) return past(true); settled(); hub(); } }, leave.size ? 'Yes, read them' : 'Yes, all of them'), back()),
      h('button.quiet.least', { onclick: some }, leave.size ? `${number(leave.size)} left out` : 'Leave some out'));
  }
  const mark = id => { const known = { claude: 'claude-code', codex: 'openai-codex', antigravity: 'google' }[id], it = known ? h('span.sign') : SIGN.chats(); if (known) it.innerHTML = marks[known]; return it; };
  async function some() {
    const fill = h('div.fill.some', null, h('p.small', { role: 'status' }, 'Looking…'));
    over(h('h2', { tabindex: -1 }, 'Leave some out'), fill, h('div.foot', null, h('button.do', { onclick: () => { forth(); past(); } }, 'Done'), h('span.small', null, 'Tap what stays private.')));
    const { chats = [] } = await get('/onboarding/connect/chats').catch(() => ({}));
    const row = c => h('button', { role: 'checkbox', 'aria-checked': String(!leave.has(c.id)), onclick(e) { leave.has(c.id) ? leave.delete(c.id) : leave.add(c.id); e.currentTarget.setAttribute('aria-checked', String(!leave.has(c.id))); } },
      h('i.box'), h('span', null, h('b', null, c.title), h('small', null, [c.app, c.folder, new Date(c.at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })].filter(Boolean).join(' · '))));
    let upto = 0;
    const more = h('button.quiet', { onclick: next });
    function next() { more.remove(); fill.append(...chats.slice(upto, upto += 100).map(row)); if (upto < chats.length) { more.textContent = `${number(chats.length - upto)} older`; fill.append(more); } }
    fill.replaceChildren(); next();
  }

  /* Where their work lives. Nothing in it is moved or changed. */
  function work(wrong) {
    const mine = page();
    const { folders } = now;
    const flip = async (path, on) => { const said = await send('work', { path, on }); await fresh(); if (mine === shown) work(!said.ok); };
    face(scene('work ' + JSON.stringify(folders), h('div.lines.some', null, folders.slice(0, 6).map(f => h('button.line', { role: 'checkbox', 'aria-checked': String(f.on), onclick: () => flip(f.path, !f.on) }, SIGN.work(), h('span', null, h('b', null, f.name)), h('i.box'))),
      !folders.length && h('p', null, 'Type a folder below.'))),
      h('h1', { tabindex: -1 }, 'Where does your work live?'), h('p', null, 'It reads there, and moves nothing. What it makes goes in a folder of its own.'),
      wrong === true && h('p.small.wrong', { role: 'alert' }, 'There is no such folder that it may read. Write it like ~/Projects.'),
      h('div.does', null, folders.some(f => f.on) ? h('button.do', { onclick: hub }, 'Done') : back()));
    const add = () => field.value.trim() && flip(field.value.trim(), true);
    const field = h('input', { type: 'text', placeholder: 'Another folder, like ~/Projects', 'aria-label': 'Another folder', autocomplete: 'off', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', onkeydown: e => e.key === 'Enter' && add() });
    dock.replaceChildren(h('div.keyline', null, field, h('button.mic', { 'aria-label': 'Add this folder', onclick: add }, icon('plus', 26))));
  }

  await hub();
  if (now && at === 'chats' && now.chats.count) past();
  if (now && at === 'work') work();
}
