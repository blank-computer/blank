// The first card. Its front is blank's name and one thing to do, and a red dot that falls towards the button that does it.
import { letters } from '../cards/page/mark.mjs'
// The wordmark as it is in its master file, `w` wide with its top left corner at x, y. It is written lying down and turned
// upright: a drawing moves what stands turned as one, so on a wide card its pixels are not laid out one by one.
const mark = (name, y, w) => {
  const all = letters(name.replace('&amp;','&'))
  if (!all) return `<text x="180" y="186" font-size="32" font-weight="600" text-anchor="middle" fill="#121212">${name}</text>`
  const k = Math.min(w / all.w,46 / all.h), n = v => +v.toFixed(2)
  const x = 180 - all.w * k / 2
  return `<g fill="#121212" transform="rotate(90)">${all.rects.map(([a,b,c,d]) => `<rect x="${n(y + (b - all.y) * k)}" y="${n(-x - (a - all.x + c) * k)}" width="${n(d * k)}" height="${n(c * k)}"/>`).join('')}</g>`
}

export function hello({ voice = false, hears = false, kind = voice ? 'elevenlabs' : 'none', name = 'blank', reads = false } = {}) {
  const cloud = voice && kind === 'elevenlabs', speaks = hears || cloud, does = speaks ? 'Say' : 'Write', safe = name.replaceAll('&','&amp;'), named = name !== 'blank'
  const ask = named ? `${does} what’s on your mind.` : 'What would you like to call me?'
  const lines = named ? [`${does} what’s`, 'on your mind.'] : ['What would you', 'like to call me?']
  return {
    text:named
      ? `**Hello. ${does} what’s on your mind.**\n\nA question, a plan, half a thought. ${speaks ? 'Press the red button, talk, and press it again.' : 'Press the red Aa.'}\n\nThe answer is a card: something to ${voice ? 'see and hear' : 'see'} on the front, and the words on the back, where you are now. One conversation, and it goes on for as long as you do.\n\n${reads ? 'I am reading what you connected. When I am done, a card says what I understood.\n\n' : ''}All of it is kept on the computer ${name} runs on. What you say goes to the model you chose${cloud ? ', and what I say aloud to your ElevenLabs account' : ''}.${cloud && !hears ? ' Your recordings go to ElevenLabs too, which writes them down.' : ''}`
      : `**Hello. I’m blank.**\n\nYou can give me a name of your own, or keep blank. ${speaks ? 'Press the red button, talk, and press it again.' : 'Press the red Aa.'}\n\nEach answer is a card: something to ${voice ? 'see and hear' : 'see'} on the front, and the words on the back, where you are now. One conversation, kept on this computer. What you say goes to the model you chose${cloud ? ', and what I say aloud to your ElevenLabs account' : ''}.${cloud && !hears ? ' Your recordings go to ElevenLabs too, which writes them down.' : ''}\n\n${reads ? 'I am reading what you connected. When I am done, a card says what I understood.\n\n' : ''}What would you like to call me?`,
    say:voice
      ? named
        ? `Hello. I’m ${name}. I live on your computer, and I answer in pictures and sound.${speaks ? ' Press the red button, and tell me what’s on your mind.' : ' Tell me what’s on your mind.'}`
        : `Hello. I’m blank. I live on your computer, and I answer in pictures and sound.${speaks ? ' Press the red button and tell me: what would you like to call me?' : ' What would you like to call me?'}`
      : undefined,
    drawing:`<svg viewBox="0 0 360 500" aria-label="${safe}. ${ask}"><rect width="360" height="500" fill="#ECEAE9"/>${mark(safe,150,200)}`
      + `<text x="180" y="262" font-size="25" font-weight="550" text-anchor="middle" fill="#121212">${lines[0]}</text><text x="180" y="292" font-size="25" font-weight="550" text-anchor="middle" fill="#121212">${lines[1]}</text>`
      + `<circle class="go" r="7" fill="#FB0248" style="offset-path:path('M180 336 V500')"/></svg>`,
  }
}
