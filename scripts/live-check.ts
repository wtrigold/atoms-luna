// Manual check against the real provider: builds a tiny app through the engineer loop.
import { runEngineer } from '../server/agents/engineer.ts';
import { llm } from '../server/llm/index.ts';
import type { Step } from '../shared/types.ts';

const steps: Step[] = [];
const t0 = Date.now();
let fileEvents = 0;
const res = await runEngineer({
  provider: llm,
  files: {},
  prompt: '<user_request>\n一个待办清单：可以添加、勾选完成、删除，按全部/未完成/已完成筛选\n</user_request>\n\nBuild the complete app now.',
  signal: new AbortController().signal,
  steps,
  hooks: { touch: () => {}, onFile: () => fileEvents++ },
});
console.log('provider', llm.name, llm.models, 'seconds', ((Date.now() - t0) / 1000).toFixed(1));
console.log('fileEvents', fileEvents, 'files', Object.fromEntries(Object.entries(res.files).map(([k, v]) => [k, v.length])));
console.log('usage', res.usage);
console.log('title', res.title, '| app', res.appName, '\nsummary', res.summary);
console.log(steps.map((s) => `${s.kind} ${s.status} ${s.path ?? ''} ${s.label.slice(0, 80).replace(/\n/g, ' ')}`).join('\n'));
