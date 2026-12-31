// The opening turn of the conversation: a card with words alone, nothing to flip, asking what the person wants to call
// their exocortex, or greeting them by the custom name they already chose.
export function hello({ voice = false, pending = false, hears = false, kind = voice ? 'elevenlabs' : 'none', name = 'blank', reads = false } = {}) {
  const cloud = voice && kind === 'elevenlabs', speaks = hears || cloud, wantsVoice = voice || pending, named = name !== 'blank'
  const privacy = `Kept on this computer. What you say goes to the model you chose${cloud ? ', and what I say aloud to your ElevenLabs account' : ''}.${cloud && !hears ? ' Your recordings go to ElevenLabs too, which writes them down.' : ''}`
  const reading = reads ? 'I am reading what you connected, and I’ll share what I understood when it’s ready.\n\n' : ''
  return {
    text: named
      ? `**Hello. I’m ${name}.**\n\n${speaks ? 'Say or write' : 'Write'} what’s on your mind.\n\n${reading}${privacy}`
      : `**What would you like to call your exocortex?**\n\nThe part of your mind that lives outside your head.\n\n${reading}${privacy}`,
    say: wantsVoice
      ? named
        ? `Hello. I’m ${name}. What’s on your mind?`
        : "Hello. What would you like to call your exocortex? It's the part of your mind that lives outside your head."
      : undefined,
  }
}
