// blank dying without warning (SIGKILL from the test) while a turn is inside a tool.
import { call, engineFor, scripted } from '../durable-helper.mjs';
const [root] = process.argv.slice(2);
const { faux, models, model } = scripted();
faux.setResponses([call('bash', { command: `printf started > ${root}/tool-ran; sleep 60` }, 'Working on it.')]);
const s = engineFor({ root }, { models }).session({ thread: 't1', cwd: root, model, emit: e => console.log(JSON.stringify(e)) });
s.prompt([{ type: 'text', text: 'LONG-JOB' }]);
