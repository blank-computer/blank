// Gentle first-card hints. Onboarding finishes cleanly inside setup.js and lands directly on Home
// with one static welcome card waiting (no auto-opening hello over Home, no "Making a card..." overlay).
const TAUGHT_HOME = 'blank-home-hint';
const taughtHome = on => { try { if (on === undefined) return sessionStorage.getItem(TAUGHT_HOME) === '1'; if (on) sessionStorage.setItem(TAUGHT_HOME, '1'); else sessionStorage.removeItem(TAUGHT_HOME); } catch { return false; } };

export function first({ page, tell, rest }) {
  return {
    draw() {
      page.classList.remove('first-day');
    },
    turned() {
      if (!taughtHome() && rest()) {
        taughtHome(true);
        tell('Tap beside the card to go Home', 6000);
      }
    },
  };
}
