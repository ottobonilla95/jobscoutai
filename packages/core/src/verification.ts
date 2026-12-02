import {brand} from './brand';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type {LookupAddress} from 'node:dns';
import { load } from 'cheerio';
import type { Verification,JobListing } from './profile';
import {parseBoard} from './source-settings';
import {ashbySchema,loadCompanyBoard} from './company-board';
import {publicData} from './source-http';

export function publicAddress(address:string):boolean {
 if(isIP(address)===4){const [a,b]=address.split('.').map(Number);return !(a===0||a===10||a===127||a>=224||a===169&&b===254||a===172&&b>=16&&b<=31||a===192&&[0,168].includes(b)||a===100&&b>=64&&b<=127||a===198&&[18,19,51].includes(b)||a===203&&b===0);}
 // Only global IPv6 unicast; reject documentation, local, mapped and transition ranges.
 return isIP(address)===6 && /^[23]/i.test(address) && !/^(2001:|2002:)/i.test(address);
}
export function pinnedLookup(addresses:LookupAddress[]):LookupFunction{
 if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new Error('This address cannot be checked.');
 return (_host,options,callback)=>options.all?callback(null,addresses):callback(null,addresses[0].address,addresses[0].family);
}
export function safeUrl(value:string){const url=new URL(value);if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443'||url.hostname.endsWith('.local')||url.hostname==='localhost')throw new Error('Only public HTTPS application pages can be checked.');return url;}
export async function publicHtml(value:string,options:{signal?:AbortSignal}={}):Promise<{html:string;url:string;status:number}>{
 let url=safeUrl(value);
 for(let hop=0;hop<4;hop++){
  options.signal?.throwIfAborted();
  const addresses=await lookup(url.hostname,{all:true});if(!addresses.length||addresses.some(a=>!publicAddress(a.address)))throw new Error('This address cannot be checked.');
  options.signal?.throwIfAborted();
  const lookupPinned=pinnedLookup(addresses);
  const page=await new Promise<{status:number;html:string;redirect?:string}>((resolve,reject)=>{
   const req=request(url,{headers:{'User-Agent':brand.httpAgent,Accept:'text/html'},lookup:lookupPinned},res=>{
    const status=res.statusCode||0;if(status>=300&&status<400){res.resume();resolve({status,html:'',redirect:res.headers.location});return;}
    if(res.headers['content-type']&&!res.headers['content-type'].includes('text/html')){res.resume();reject(new Error('The application page is not readable HTML.'));return;}
    let size=0;const chunks:Buffer[]=[];res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){res.destroy();reject(new Error('Page exceeds the check limit.'));}else chunks.push(chunk);});
    res.on('end',()=>resolve({status,html:Buffer.concat(chunks).toString('utf8')}));res.on('error',reject);
   });const timeout=setTimeout(()=>req.destroy(new Error('Page check timed out.')),12000);const abort=()=>req.destroy(new Error('Page check cancelled.'));options.signal?.addEventListener('abort',abort,{once:true});req.on('close',()=>{clearTimeout(timeout);options.signal?.removeEventListener('abort',abort);});req.on('error',reject);if(options.signal?.aborted)abort();else req.end();
  });
  if(page.redirect){url=safeUrl(new URL(page.redirect,url).href);continue;}
  return {...page,url:url.href};
 }
 throw new Error('Too many redirects; check the application route manually.');
}
export function inspectPage(html:string,url:string,status:number):Pick<Verification,'status'|'applicationUrl'>{
 const $=load(html);$('script,style,nav,footer').remove();const text=$('body').text().replace(/\s+/g,' ');
 if(status===404||status===410||/no longer accepting applications|this (job|position|vacancy) (is|has been) (closed|filled)|job (not found|is no longer available)/i.test(text))return {status:'closed' as const,applicationUrl:null};
 if(status!==200||/captcha|verify you are human|security check|sign in to continue/i.test(text))return {status:'unknown' as const,applicationUrl:null};
 const form=$('form').filter((_,e)=>/resume|curriculum|type=["']file["']/i.test($(e).html()||'')).first();
 if(form.length)return {status:'open' as const,applicationUrl:url};
 let applicationUrl:string|null=null;
 $('a[href]').each((_,a)=>{if(applicationUrl||!/^(apply|apply now|apply for this (job|role)|submit application|easy apply)$/i.test($(a).text().trim()))return;try{applicationUrl=safeUrl(new URL($(a).attr('href')!,url).href).href;}catch{}});
 return {status:'unknown' as const,applicationUrl};
}
/**
 * LinkedIn's public job page never contains an application form: Easy Apply and the
 * employer's own link both sit behind LinkedIn sign-in. Its live Apply control is
 * still observable, and closed postings replace it with a closure notice. A page
 * with that control (and no closure) is an open route through LinkedIn.
 */
export function linkedInApplyRoute(html:string,url:string,status:number):'onsite'|'offsite'|null{
 let page:URL;try{page=new URL(url);}catch{return null;}
 if(status!==200||!/(^|\.)linkedin\.com$/.test(page.hostname)||!/^\/jobs\/view\/[^/]+/.test(page.pathname))return null;
 if(/no longer accepting applications/i.test(html))return null;
 const $=load(html),controls=$('[data-tracking-control-name]').map((_,e)=>$(e).attr('data-tracking-control-name')||'').get();
 const impressions=$('[data-impression-id]').map((_,e)=>$(e).attr('data-impression-id')||'').get();
 if(controls.some(name=>/^public_jobs_apply-link-onsite/.test(name)))return 'onsite';
 if([...controls,...impressions].some(name=>/^public_jobs_apply-link-offsite/.test(name)))return 'offsite';
 return null;
}
export type ListingVerification=Verification&{replacement?:JobListing};
type VerifyOptions={job?:Pick<JobListing,'title'|'location'> & Partial<Pick<JobListing,'company'|'description'|'sourceKey'>>;readBoard?:typeof loadCompanyBoard;readAshbyBoard?:(url:string)=>Promise<unknown>;deadline?:number};
const identityText=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();
async function verifyLinkedInOnEmployerBoard(url:string,read:typeof publicHtml,options:VerifyOptions,checkedAt:string):Promise<ListingVerification|null>{
 const original=safeUrl(url),job=options.job;
 if(original.hostname!=='www.linkedin.com'||!original.pathname.startsWith('/jobs/view/')||job?.sourceKey!=='linkedin'||!job.company||!job.description||Date.now()>=(options.deadline??Infinity))return null;
 const slug=job.company.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
 if(slug.length<2||slug.length>50)return null;
 const board=parseBoard(`https://jobs.ashbyhq.com/${slug}`);
 if(!board)return null;
 try{
  const candidates=(await (options.readBoard||loadCompanyBoard)(board)).filter(candidate=>identityText(candidate.title)===identityText(job.title));
  const location=identityText(job.location.split(',').at(-1)||'');
  const words=(value:string)=>new Set(value.toLowerCase().match(/[a-z0-9]{4,}/g)||[]);
  const originalWords=words(job.description);
  const matches=candidates.filter(candidate=>{
   if(!location||!identityText(candidate.location).includes(location))return false;
   const candidateWords=words(candidate.description||'');
   if(originalWords.size<80||candidateWords.size<80)return false;
   return [...originalWords].filter(word=>candidateWords.has(word)).length/Math.min(originalWords.size,candidateWords.size)>=0.95;
  });
  if(matches.length!==1||Date.now()>=(options.deadline??Infinity))return null;
  const official=await verifyAshbyListing(matches[0].url,read,{...options,job:matches[0]},checkedAt);
  if(official?.status!=='open'||!official.applicationUrl)return null;
  return {...official,note:'The exact title, location, and posting text match the employer Ashby board, and its application form is reachable. No application was submitted.'};
 }catch{return null;}
}
async function verifyAshbyListing(url:string,read:typeof publicHtml,options:VerifyOptions,checkedAt:string):Promise<ListingVerification|null>{
 if(read!==publicHtml&&!options.readAshbyBoard)return null;
 const original=safeUrl(url),parts=original.pathname.split('/').filter(Boolean);
 if(original.hostname!=='jobs.ashbyhq.com'||parts.length!==2)return null;
 const board=parseBoard(`${original.origin}/${parts[0]}`);if(!board)return null;
 try{
  const endpoint=`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(board.slug)}?includeCompensation=true`;
  const raw=await (options.readAshbyBoard?options.readAshbyBoard(endpoint):publicData(endpoint,'Ashby application check').then(JSON.parse));
  const jobs=ashbySchema.parse(raw).jobs.filter(job=>{
   const posted=safeUrl(job.jobUrl),segments=posted.pathname.split('/').filter(Boolean);
   return posted.hostname==='jobs.ashbyhq.com'&&segments.length===2&&segments[0].toLowerCase()===parts[0].toLowerCase()&&segments[1]===parts[1];
  });
  if(jobs.length!==1)return {status:'unknown',applicationUrl:null,checkedAt,note:'The official Ashby board did not confirm this exact posting.'};
  const job=jobs[0];
  if(options.job&&identityText(job.title)!==identityText(options.job.title))return {status:'unknown',applicationUrl:null,checkedAt,note:'The official posting title changed; its fit needs reassessment.'};
  if(!job.applyUrl)return {status:'unknown',applicationUrl:null,checkedAt,note:'The official posting has no application URL.'};
  const posting=safeUrl(job.jobUrl),application=safeUrl(job.applyUrl);
  if(application.origin!==posting.origin||application.pathname!==`${posting.pathname.replace(/\/$/,'')}/application`)return {status:'unknown',applicationUrl:null,checkedAt,note:'The official application route could not be validated.'};
  const page=await read(application.href);
  if(page.status!==200||page.url!==application.href)return {status:'unknown',applicationUrl:null,checkedAt,note:'The official application route did not open.'};
  return {status:'open',applicationUrl:application.href,checkedAt,note:'The official Ashby board lists this posting and its application route is reachable. No application was submitted.'};
 }catch{return null;}
}
async function recoverListing(url:string,read:typeof publicHtml,options:VerifyOptions,checkedAt:string):Promise<ListingVerification|null>{
 const original=safeUrl(url),slug=original.pathname.split('/').filter(Boolean)[0];
 const board=parseBoard(`${original.origin}/${slug}`);
 if(!board||!options.job||!identityText(options.job.title)||!identityText(options.job.location))return null;
 const recovery:NonNullable<Verification['recovery']>={originalUrl:url,boardUrl:board.url,outcome:'unavailable'};
 const unknown=(note:string):ListingVerification=>({status:'unknown',applicationUrl:null,checkedAt,note,recovery});
 try{
  if(Date.now()>=(options.deadline??Infinity))return unknown('The old job URL is unavailable. Its employer board still needs checking.');
  // Only the original, supported employer board is allowed. Never search for a
  // similarly named company or substitute a different title/location.
  const jobs=await (options.readBoard||loadCompanyBoard)(board);
  const matches=jobs.filter(job=>{
   const candidate=safeUrl(job.url);
   return candidate.origin===original.origin&&candidate.pathname.split('/').filter(Boolean)[0]===slug&&
    identityText(job.title)===identityText(options.job!.title)&&identityText(job.location)===identityText(options.job!.location);
  });
  if(!matches.length){recovery.outcome='not_found';return {status:'closed',applicationUrl:null,checkedAt,note:'The old job URL is unavailable; no exact title and location match was found on its current employer board.',recovery};}
  if(matches.length!==1){recovery.outcome='ambiguous';return unknown('The old job URL is unavailable. Multiple matching board entries need a manual identity check.');}
  const replacement=matches[0];
  if(replacement.url===url||!replacement.description||Date.now()>=(options.deadline??Infinity))return unknown('The employer board lists a matching role, but its current details and route could not be confirmed.');
  const page=await read(replacement.url),inspected=inspectPage(page.html,page.url,page.status);
  if(page.status!==200||page.url!==replacement.url||inspected.status==='closed')return unknown('A possible replacement job URL could not be confirmed. Check the employer board manually.');
  recovery.outcome='recovered';recovery.replacementUrl=replacement.url;
  return {...inspected,checkedAt,recovery,replacement,note:'Recovered a matching title and location from the same employer board. Previous fit and job terms must be reassessed against the current listing. No application was submitted.'};
 }catch{return unknown('The old job URL is unavailable and its employer board could not be checked. This does not establish that the vacancy is closed.');}
}
export async function verifyListing(url:string,read=publicHtml,options:VerifyOptions={}):Promise<ListingVerification>{
 const checkedAt=new Date().toISOString();
 try{
  const ashby=await verifyAshbyListing(url,read,options,checkedAt);if(ashby)return ashby;
  const first=await read(url);const found=inspectPage(first.html,first.url,first.status);
  if(found.status==='closed'){const recovered=await recoverListing(url,read,options,checkedAt);if(recovered)return recovered;}
  if(found.status==='closed')return {...found,checkedAt,note:'The listing reports that it is closed or unavailable.'};
  if(found.status==='open')return {...found,checkedAt,note:'A reachable application form was found. No application was submitted.'};
  if(found.applicationUrl&&found.applicationUrl!==first.url){const final=await read(found.applicationUrl);const result=inspectPage(final.html,final.url,final.status);return {status:result.status,applicationUrl:final.url,checkedAt,note:result.status==='open'?'The linked application form is reachable. No application was submitted.':'The linked page needs a manual application-route check.'};}
  const employer=await verifyLinkedInOnEmployerBoard(url,read,options,checkedAt);if(employer)return employer;
  const linkedIn=linkedInApplyRoute(first.html,first.url,first.status);
  if(linkedIn)return {status:'open',applicationUrl:first.url,checkedAt,note:linkedIn==='onsite'?'LinkedIn shows an active Easy Apply button for this posting; applying requires LinkedIn sign-in. No application was submitted.':'LinkedIn shows an active Apply button that leads to the employer\'s site after LinkedIn sign-in. No application was submitted.'};
  return {status:'unknown',applicationUrl:found.applicationUrl,checkedAt,note:'A working application form could not be confirmed. Check manually; login or JavaScript may be required.'};
 }catch{return {status:'unknown',applicationUrl:null,checkedAt,note:'The page could not be safely reached or verified. Check the original listing manually.'};}
}
