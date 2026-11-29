import type { Job, Profile } from './profile';
import { strategyDecision, type Decision, type Strategy } from './strategy';
/** With a strategy, stored evaluations are re-decided under the current rule without another AI call. */
export function recommendation(job:Job,strategy?:Strategy):Decision {
 const evaluation=job.assessment?.evaluation;
 const automatic=evaluation&&strategy?strategyDecision(strategy,evaluation):evaluation?.decision;
 if(job.verification?.status==='closed'||job.duplicateOf||job.assessment?.eligibility==='ineligible'||automatic==='exclude')return 'exclude';
 const manual=job.tracking?.recommendation;
 let decision:Decision=manual&&manual!=='automatic'?manual:automatic||(!job.assessment?'research':job.assessment.eligibility==='uncertain'?'apply_verify':'apply');
 if(decision==='apply'&&(!job.verification||job.verification.status!=='open'||Date.now()-Date.parse(job.verification.checkedAt)>14*86400000))decision='apply_verify';
 return decision;
}
export function strongMatch(job:Job,profile:Profile,version:number){return job.status!=='dismissed'&&job.evaluatedVersion===version&&Boolean(job.assessment&&job.assessment.score>=profile.minimumScore)&&['apply','apply_verify'].includes(recommendation(job,profile.strategy));}
export const recommendationLabels={apply:'Apply',apply_verify:'Apply + verify',research:'Research',exclude:'Exclude'};
