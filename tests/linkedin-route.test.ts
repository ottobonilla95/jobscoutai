import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyListing,linkedInApplyRoute} from '../packages/core/src/verification';

// Markup mirrors LinkedIn's public job page: the Apply control is a button, never a form.
const url='https://www.linkedin.com/jobs/view/4455312699/';
const page=(cta:string)=>`<html><body><h1>Forward Deployed Engineer</h1><div class="top-card-layout__cta-container">${cta}</div><a href="https://www.linkedin.com/login">Sign in</a><section>Build agents with customers.</section></body></html>`;
const onsite=page('<button class="apply-button" data-tracking-control-name="public_jobs_apply-link-onsite"> Apply </button>');
const offsite=page('<button id="topbar-apply" data-tracking-control-name="public_jobs_contextual-sign-in-modal_ssr-ui-lib-outlet-button"> Apply </button><div class="contextual-sign-in-modal" data-impression-id="public_jobs_apply-link-offsite_contextual-sign-in-modal"><button data-tracking-control-name="public_jobs_apply-link-offsite_contextual-sign-in-modal_modal_dismiss"></button></div>');
const closed=page('<figure class="closed-job"><figcaption>No longer accepting applications</figcaption></figure>');
const noButton=page('<!----><!---->');

test('a live LinkedIn Apply button is an open route through LinkedIn',async()=>{
 for(const [html,kind] of [[onsite,'onsite'],[offsite,'offsite']] as const){
  assert.equal(linkedInApplyRoute(html,url,200),kind);
  const result=await verifyListing(url,async target=>({url:target,status:200,html}));
  assert.equal(result.status,'open');assert.equal(result.applicationUrl,url);assert.match(result.note||'',/LinkedIn sign-in/);
 }
});

test('closed, button-less, throttled or non-LinkedIn pages are not confirmed by the LinkedIn rule',async()=>{
 assert.equal((await verifyListing(url,async target=>({url:target,status:200,html:closed}))).status,'closed');
 assert.equal((await verifyListing(url,async target=>({url:target,status:200,html:noButton}))).status,'unknown');
 assert.equal((await verifyListing(url,async target=>({url:target,status:429,html:onsite}))).status,'unknown');
 assert.equal(linkedInApplyRoute(onsite,'https://www.linkedin.com/company/example/',200),null);
 assert.equal(linkedInApplyRoute(onsite,'https://linkedin.example.com/jobs/view/1/',200),null);
 assert.equal(linkedInApplyRoute(onsite,'https://notlinkedin.com/jobs/view/1/',200),null);
});
