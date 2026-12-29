// Why a turn broke off, for him: one of these sentences and never the raw fault, which may hold paths or secrets.
const FAULTS = [
  [/^This preview has used its answers/, 'This preview has used up the answers it was allowed. What you said is kept, and it needs a new start to go on.'],
  [/^The sign-in runs out soon/, 'This preview waits for your own blank to renew the Claude sign-in. That happens when your own blank next answers you. Then try again here.'],
  [/No Pi model is signed in/, 'No model is signed in.'],
  [/-122\b|EDQUOT|ENOSPC|no space left|disk quota/i, 'This computer had no room for temporary files.'],
  [/one\.sqlite|storage|sqlite|database|Pi Durable stopped|conversation is closed/i, 'The store that holds the conversation stopped working.'],
  [/context.?(?:length|window)|too (?:long|large)|maximum.{0,20}tokens|prompt is too/i, 'The conversation is too large for the model.'],
  [/\b40[13]\b|unauthori[sz]ed|forbidden|sign(?:ed)?.?in|log(?:ged)?.?in|credential|api.?key|authentication|oauth/i, 'The model did not accept the sign-in.'],
  [/E(?:CONN|NOTFOUND|PIPE|HOST|AI_)|fetch failed|network|socket|connection|timed? ?out|terminated/i, 'The connection to the model was lost.'],
  [/\b5\d\d\b|server error|internal error|unavailable|bad gateway/i, 'The service that runs the model had a fault.'],
];
export const whyBroken = error => FAULTS.find(([pattern]) => pattern.test(String(error)))?.[1] ?? 'Something went wrong while answering.';
