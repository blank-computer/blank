// Read-only Inbox bridge over the person's own Gmail connection (server/connect/gmail.mjs).
export function inbox(mail, { onChange = () => {} } = {}) {
  const connected = () => Boolean(mail?.state().connected)

  async function list() {
    if (!connected()) return { status: 409, body: { error: 'not connected', connected: false } }
    try {
      const messages = await mail.inbox({ most: 30 })
      return { status: 200, body: { address: mail.state().who ?? '', messages } }
    } catch (err) {
      if (err?.code === 'ended') { onChange(); return { status: 409, body: { error: 'not connected', connected: false } } }
      return { status: 503, body: { error: 'inbox unavailable' } }
    }
  }

  async function text(id) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
      return { status: 404, body: { error: 'message not found' } }
    if (!connected()) return { status: 409, body: { error: 'not connected', connected: false } }
    try {
      const m = await mail.message(id)
      return { status: 200, body: { text: m.text } }
    } catch (err) {
      if (err?.code === 'missing') return { status: 404, body: { error: 'message not found' } }
      if (err?.code === 'ended') { onChange(); return { status: 409, body: { error: 'not connected', connected: false } } }
      return { status: 503, body: { error: 'inbox unavailable' } }
    }
  }

  return { connected, list, text }
}
