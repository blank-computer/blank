// The static welcome card created when onboarding finishes: a clean SVG front and a plain spoken/text back
// explaining what the exocortex is and how Cards, Voice, and Home work. No AI turn required.
const esc = s => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')

function welcomeDrawing(who) {
  const label = who.length > 18 ? who.slice(0, 17) + '…' : who
  return `<svg viewBox="0 0 360 500" aria-label="Welcome to ${esc(who)}">` +
    `<rect x="0" y="0" width="360" height="500" fill="#FFFFFF"/>` +
    `<rect x="134" y="128" width="92" height="120" rx="16" fill="#ECEAE9" transform="rotate(10 180 188)"/>` +
    `<rect x="122" y="138" width="98" height="126" rx="16" fill="#FFFFFF" stroke="#121212" stroke-width="4"/>` +
    `<line x1="144" y1="176" x2="198" y2="176" stroke="#121212" stroke-width="3.5" stroke-linecap="round"/>` +
    `<line x1="144" y1="198" x2="198" y2="198" stroke="#121212" stroke-width="3.5" stroke-linecap="round"/>` +
    `<line x1="144" y1="220" x2="176" y2="220" stroke="#121212" stroke-width="3.5" stroke-linecap="round"/>` +
    `<circle cx="212" cy="146" r="9" fill="#FB0248"/>` +
    `<text x="180" y="330" text-anchor="middle" font-size="30" font-weight="600" fill="#121212">Welcome to ${esc(label)}</text>` +
    `<text x="180" y="366" text-anchor="middle" font-size="16" fill="#5E5A59">Tap to read · Swipe when done</text>` +
    `</svg>`
}

export function hello({ voice = false, pending = false, hears = false, kind = voice ? 'elevenlabs' : 'none', name = 'blank', reads = false } = {}) {
  const who = name || 'blank'
  const cloud = voice && kind === 'elevenlabs'
  const canSpeak = hears || cloud
  const wantsVoice = voice || pending
  const privacy = `Everything stays on this computer. What you say goes to the model you chose${cloud ? ', and what I say aloud to your ElevenLabs account' : ''}.${cloud && !hears ? ' Your recordings go to ElevenLabs too, which writes them down.' : ''}`
  const reading = reads ? 'I am reading what you connected, and I’ll share what I understood when it’s ready.\n\n' : ''
  const howToTalk = canSpeak
    ? 'Tap the button at the bottom to speak, or tap **Aa** to type.'
    : 'Tap **Aa** at the bottom to type.'
  return {
    drawing: welcomeDrawing(who),
    text: `**Welcome to ${who}.**\n\nYour personal exocortex — one quiet place for your thoughts, answers, and projects.\n\n- **Cards:** Every answer arrives as a card. Tap a card to flip it, and swipe left or right to move through your cards.\n- **Talk or type:** ${howToTalk}\n- **Home:** Tap beside any card to return to Home, where you can check Usage and switch models, open Projects, Messages, or Browser.\n\n${reading}${privacy}`,
    say: wantsVoice
      ? `Welcome to ${who}. Every answer arrives here as a card. Tap a card to flip it, swipe to move on, and tap beside a card to go Home.`
      : undefined,
  }
}
