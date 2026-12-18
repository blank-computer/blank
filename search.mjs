// Long-term memory is the record: ground truth (the person's prompts, agents'
// replies, shown artifacts, and questions/answers) across every thread in
// threads/ and imported history in record/. Secrets are masked on output.
//   node search.mjs <words…>                              find across ground truth (person's words first, newest first)
//   node search.mjs --thread <id>                         read one thread's ground truth without tool noise
//   node search.mjs --since <when> [--until <when>]       read ground truth chronologically (24h, 7d, 2w, YYYY-MM-DD)
//   node search.mjs --since <when> --until <when> <words…>  keyword search restricted to a time window
import { root } from './home.mjs';
import { parseTime, searchMemory } from './memory.mjs';

const args = process.argv.slice(2);
const usageText = 'usage: node search.mjs [--since <when>] [--until <when>] [<words…>] | --thread <id>\n  <when>: 24h, 7d, 2w, or YYYY-MM-DD';
const usage = (code = 2) => { (code ? console.error : console.log)(usageText); process.exit(code); };
if (!args.length) usage();
if (args[0] === '--help' || args[0] === '-h') usage(0);

let threadRef = null, minT = -Infinity, maxT = Infinity;
const terms = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--help' || args[i] === '-h') usage(0);
  else if (args[i] === '--thread') threadRef = args[++i]?.replace(/\/$/, '') || usage();
  else if (args[i] === '--since') { minT = parseTime(args[++i], false); if (!Number.isFinite(minT)) usage(); }
  else if (args[i] === '--until') { maxT = parseTime(args[++i], true); if (!Number.isFinite(maxT)) usage(); }
  else terms.push(args[i]);
}
if (!threadRef && !terms.length && minT === -Infinity && maxT === Infinity) usage();

const res = searchMemory({
  root,
  thread: threadRef,
  terms,
  since: Number.isFinite(minT) ? minT : null,
  until: Number.isFinite(maxT) ? maxT : null,
});
for (const w of res.warnings) console.error(w);
if (res.error) { console.error(res.error); process.exit(1); }
if (res.text) process.stdout.write(res.text);
