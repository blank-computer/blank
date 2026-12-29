// What is really on top, asked of the page itself and not remembered. It goes with every word he says and is told to the
// server after every change. If the page is hidden, still moving, two things share the screen, or what is open is not
// running, the answer is null: unknown is said as unknown.
export function seen() {
  if (document.visibilityState !== 'visible' || document.querySelector('.flyer, .gone, .sunk, .moving')) return null;
  if (['#home', '#deck'].some(s => document.querySelector(s).getAnimations().length)) return null;
  const across = [.1, .3, .5, .7, .9], down = [.25, .45, .65];
  const found = down.flatMap(y => across.map(x => document.elementFromPoint(innerWidth * x, innerHeight * y)?.closest('[data-place]'))).filter(Boolean);
  if (!found.length || found.some(el => el !== found[0])) return null;
  const { place: view, cardKey: key, cardV: v, target, scope, state } = found[0].dataset;
  if (view === 'stage' && state !== 'live') return null;
  return view === 'home' ? { view } : view === 'list' ? { view, project: scope || null } : view === 'card' ? { view, project: scope || null, key, v }
    : view === 'history' ? { view, key, v } : { view, key, v, target };
}
