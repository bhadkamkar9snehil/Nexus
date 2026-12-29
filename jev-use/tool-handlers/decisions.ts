import {askJev} from '../jev-questions.js';
import {jevQuality} from '../jev-quality.js';
import { decide } from '../decisions.js';
import {semanticJudge} from '../semantic-intelligence.js';
import type { ToolRegistry } from '../tool-registry.js';
import type { ToolInvocation } from '../tool-context.js';

export function registerDecisionsTools(registry: ToolRegistry<ToolInvocation>) {
  registry.bind('judge_candidates',async ({args,addUsage})=>JSON.stringify(await semanticJudge(args,addUsage)));
  registry.bind('judge_questions',async({args,addUsage})=>JSON.stringify(await askJev(args,addUsage)));
  registry.bind('judge_accuracy',async({args})=>JSON.stringify(await jevQuality(args)));
  for(const name of ['suggest_workflow','rank_results','diagnose_failure','judge_result'])
    registry.bind(name,({args,addUsage})=>decide(name,args,addUsage));
}
