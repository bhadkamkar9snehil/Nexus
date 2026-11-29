// Provider-independent role definitions and team templates. Labels describe capability, not permission.
export const roles=Object.freeze({
 planner:{kind:'plan',description:'Decompose requirements and dependencies; identify open questions',skills:['planning']},
 developer:{kind:'implement',description:'Implement scoped code changes in an assigned workspace',skills:['coding']},
 tester:{kind:'test',description:'Execute focused tests and report reproducible evidence',skills:['testing']},
 reviewer:{kind:'review',description:'Review changes and evidence independently',skills:['review']},
 docs:{kind:'other',description:'Maintain project documentation and decisions',skills:['documentation']},
 operations:{kind:'other',description:'Perform authorized operational work and report observed state',skills:['operations']}
});
export const roleNames=Object.keys(roles);
const tag=/^[a-z][a-z0-9_.-]{0,39}$/;
export function tags(raw,label='tags',max=24){
 if(raw==null)return [];
 if(!Array.isArray(raw)||raw.length>max||raw.some(x=>typeof x!=='string'||!tag.test(x)))throw Error('Invalid '+label);
 return [...new Set(raw)].sort();
}
export function roleRequirements(raw){
 const role=raw.role??null;if(role!==null&&!Object.hasOwn(roles,role))throw Error('Unknown agent role');
 const requiredSkills=tags(raw.requiredSkills,'required skills');
 if(role&&raw.kind&&raw.kind!==roles[role].kind)throw Error('Task kind does not match requested role');
 return {role,requiredSkills:[...new Set([...requiredSkills,...(role?roles[role].skills:[])])].sort()};
}
export function roleExclusions(candidate,request){
 const reasons=[];
 if(request.role&&!(candidate.roles??[]).includes(request.role))reasons.push('required role not configured');
 for(const skill of request.requiredSkills??[])if(!(candidate.skills??[]).includes(skill))reasons.push('required skill missing: '+skill);
 if(request.contextRequired&&!(candidate.projects??[]).includes(request.project))reasons.push('project context membership missing');
 if(request.effort&&candidate.effort!==request.effort)reasons.push('reasoning effort mismatch');
 return reasons;
}
export const templates=Object.freeze({
 delivery:[{id:'plan',role:'planner',dependsOn:[]},{id:'implement',role:'developer',dependsOn:['plan']},{id:'test',role:'tester',dependsOn:['implement']},{id:'review',role:'reviewer',dependsOn:['test']}],
 diagnose:[{id:'investigate',role:'operations',dependsOn:[]},{id:'plan',role:'planner',dependsOn:['investigate']},{id:'review',role:'reviewer',dependsOn:['plan']}],
 documentation:[{id:'draft',role:'docs',dependsOn:[]},{id:'review',role:'reviewer',dependsOn:['draft']}]
});
export function compileTeam(raw){
 const template=Object.hasOwn(templates,raw.template)?templates[raw.template]:null;
 if(!template||!raw.tasks||typeof raw.tasks!=='object')throw Error('Known team template and explicit tasks required');
 if(Object.keys(raw.tasks).some(k=>!template.some(s=>s.id===k)))throw Error('Unknown team slot');
 const steps=template.map(s=>{
  const t=raw.tasks[s.id];if(!t||typeof t.goal!=='string'||!t.goal.trim()||typeof t.acceptance!=='string'||!t.acceptance.trim())throw Error('Goal and acceptance required for '+s.id);
  return {...t,id:s.id,role:s.role,kind:roles[s.role].kind,dependsOn:s.dependsOn,review:t.review===true};
 });
 return {title:raw.title,project:raw.project,deadline:raw.deadline,maxParallel:raw.maxParallel,maxTokens:raw.maxTokens,maxAddedSteps:raw.maxAddedSteps,allowFullChildren:raw.allowFullChildren,confirm:raw.confirm,idempotencyKey:raw.idempotencyKey,depth:raw.depth,steps};
}
export function teamCatalog(){return {schema:1,roles,templates,capabilitySource:'operator-configured profile tags; no inferred tool authorization'};}
