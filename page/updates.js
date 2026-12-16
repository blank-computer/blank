// An update changed core page files they have their own version of (the server lists them): say so on the dashboard.
// Every thread's agent is told the same and merges it, so this only points there. Apart from app.js, so it holds if that is theirs.
const files = await fetch('/page-updates').then(r => r.ok ? r.json() : [], () => []);
if (files.length) {
  const note = Object.assign(document.createElement('p'), { id: 'merge', textContent:
    `imperfect was updated, and you have your own version of ${files.join(', ')}. Yours still runs, without the update. Start a thread and ask its agent to merge the update into yours.` });
  document.getElementById('dash')?.prepend(note);
}
