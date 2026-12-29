// Secrets never leave the record: masked by key shapes, URL credentials, bearer
// tokens, passwords said in words, and long runs after key/token/secret/password.
const SHAPES = [/sk_(live|test)_[A-Za-z0-9]{16,}/, /\bsk_[A-Za-z0-9]{24,}/, /rk_(live|test)_[A-Za-z0-9]{16,}/, /whsec_[A-Za-z0-9]{16,}/, /\bam_[a-z]{2}_[a-f0-9]{32,}/,
  /\bic_[A-Za-z0-9]{16,}/, /\btskey-[a-z]+-/, /\bsk-[A-Za-z0-9_-]{16,}/, /\bgithub_pat_[A-Za-z0-9_]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[a-z]-[A-Za-z0-9-]{10,}/, /\bAKIA[0-9A-Z]{16}\b/, /\b[prs]k_(live|test)_[A-Za-z0-9]{8,}/, /\bcf[a-z]{1,3}_[A-Za-z0-9]{30,}/,
].map(p => new RegExp(`(?:${p.source})[\\w-]*`, 'g'));
export const mask = text => SHAPES.reduce((out, shape) => out.replace(shape, '[redacted]'), String(text)
  .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]')
  .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:'"]+:[^\s/@'"]+@/gi, '$1[redacted]@')
  .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/g, 'Bearer [redacted]')
  .replace(/\b((?:sudo|password)(?: password)?(?: is|:)\s+)(?!\[redacted\]|(?:required|needed|not|no|available|enabled|disabled|blocked|missing|set|the|a|an|only|still|now|fine|ok|okay|working|asked|prompting|wrong|correct|right|changed|in|on)\b)[^\s,.;)]+/gi, '$1[redacted]')
  .replace(/(\S{4,})(\s+is\s+(?:the|my|his)\s+(?:sudo\s+)?(?:password|passcode|pin)\b)/gi, (all, word, rest) => (/[\d\W_]|[a-z][A-Z]/.test(word) && word !== '[redacted]' ? `[redacted]${rest}` : all))
  .replace(/\b((?:key|token|secret|password)s?["']?\s*(?:is|[:=])?\s*["']?)[A-Za-z0-9+/_.=-]{20,}/gi, '$1[redacted]'));
