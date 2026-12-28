import {askJev} from '../jev-questions.js';
import {jevQuality} from '../jev-quality.js';
import { decide } from '../decisions.js';
import {semanticJudge} from '../semantic-intelligence.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerDecisionsTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('jev_semantic_judge',async ({args,addUsage})=>JSON.stringify(await semanticJudge(args,addUsage)));
  registry.bind('jev_ask',async({args,addUsage})=>JSON.stringify(await askJev(args,addUsage)));
  registry.bind('jev_quality',async({args})=>JSON.stringify(await jevQuality(args)));
  for(const name of ['jev_select_workflow','jev_rank_results','jev_classify_failure','jev_verify_result'])
    registry.bind(name,({args,addUsage})=>decide(name,args,addUsage));
}
