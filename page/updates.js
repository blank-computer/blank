// What the dashboard says by itself, from the server: a plugin that did not load, and core page files an update changed
// while they have their own version (every thread's agent is told the same, and merges it). Apart from app.js, so it
// holds if that is theirs.
const notices = await fetch('/notices', { headers: { authorization: `Bearer ${localStorage.secret ?? ''}` } }).then(r => r.ok ? r.json() : [], () => []);
if (notices.length) document.getElementById('dash')?.prepend(Object.assign(document.createElement('p'), { id: 'merge', textContent: notices.join('\n\n') }));
