// blank dying without warning (SIGKILL from the test) while a turn, or a helper, is inside a tool.
import { call, createEngine, scripted } from '../durable-helper.mjs';
const [root, helper] = process.argv.slice(2);
const { faux, models, model } = scripted();
faux.setResponses([call('bash', { command: `printf started > ${root}/tool-ran; sleep 60` }, 'Working on it.')]);
const s = createEngine({ root, models, model, emit: e => console.log(JSON.stringify(e)) });
if (helper) await s.help(helper, 'LONG-JOB');
else s.prompt([{ type: 'text', text: 'LONG-JOB' }]);
