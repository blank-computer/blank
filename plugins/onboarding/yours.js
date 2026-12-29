// One moment in the way in: what it is called, a look at the background changing, and that everything here can be changed by
// asking. It stands alone. Whoever shows it gives it the card and says what comes after, so it can stand anywhere in a longer way.
import { calm, h, icon } from '/bits.js';
import { wear } from '/look.js';

const WALLS = ['hills', 'tide', 'sun', 'dots', 'garden', 'plain'];
export function yours({ card, face, name, dock, page, post, done }) {
  let at = -1, busy = false;
  const wall = () => at < 0 ? undefined : WALLS[at];
  const scene = () => { const it = h('div.scene.named', null, name(field.value.trim() || undefined)); it.dataset.of = `yours ${field.value.trim()}`; return it; };
  // Shown on the page itself, and kept only when they go on.
  function another() {
    at = (at + 1) % WALLS.length;
    page.style.background = wall() === 'plain' ? 'var(--ground)' : `var(--ground) url("/look/wall-${wall()}.svg") 50% 100% / cover no-repeat`;
    if (!calm.matches) page.animate([{ opacity: .55 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' });
  }
  const send = h('button.mic', { 'aria-label': 'Go on', onclick: () => go() }, icon('send', 26));
  const field = h('input', { type: 'text', maxlength: 24, placeholder: 'Give it a name', 'aria-label': 'Your name for it', autocomplete: 'off', autocapitalize: 'words', spellcheck: 'false', enterkeyhint: 'go',
    oninput: () => card.querySelector('.scene')?.replaceWith(scene()), onkeydown: e => e.key === 'Enter' && go() });
  function ask(title = 'Make it yours.', why = 'This is your place. The name, the background, the whole look: ask, and it changes.') {
    face(scene(), h('h1', { tabindex: -1 }, title), h('p', null, why),
      h('div.does', null, h('button.do', { onclick: another }, 'Change the background'), h('button.quiet', { onclick: leave }, 'Not now')));
  }
  function leave() { if (!busy) { page.style.removeProperty('background'); done(); } }
  async function go() {
    const said = field.value.trim();
    if (busy) return;
    if (!said && !wall()) return leave();
    busy = true;
    const res = await post('/look', { ...(said && { name: said }), wallpaper: wall() }).catch(() => ({ status: 0 }));
    busy = false;
    if (!res.ok) return res.status === 422 ? ask('Another name?', 'Up to 24 letters, numbers and spaces.') : ask('That didn’t arrive.', 'Try again, or go on and ask for it later.');
    wear(res); // from here on it goes by its new name
    done();
  }
  dock.replaceChildren(h('div.keyline', null, field, send));
  ask();
  if (!matchMedia('(pointer: coarse)').matches) field.focus({ preventScroll: true });
}
