// Run: node --test backend/tests/aaDemoNotification.test.cjs (Node 22.13+)
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { stripTypeScriptTypes } = require("node:module");
const vm = require("node:vm");
const path = require("node:path");

function loadSource(relative, tail, context) {
  const source = readFileSync(path.join(__dirname, relative), "utf8")
    .replace(/^import .*\n/gm, "")
    .replace(/^export default .*;?\s*$/gm, "")
    .replace(/^export /gm, "");
  vm.runInNewContext(stripTypeScriptTypes(source) + "\n" + tail, context);
}
const identity = {};
loadSource("../src/services/tenantCommunicationIdentity.ts",
  "this.api = { tenantCommunicationIdentity, tenantOwnerEmail, tenantSmsFrom, validateTenantAlertRecipient, resolveCommunicationTenantSlug, emailProviderAccepted, smsProviderAccepted };", identity);
const api = identity.api;
const AA = "actual-assistant-llc";
const G2G = "g2g-roofing";
const AA_OWNER = "actualassistant.ai@gmail.com";

async function notify(overrides = {}, env = { G2G_GMAIL_TO: "g2g@example.com", ALERT_EMAIL_TO: "fallback@example.com" }, provider = { ok: true }) {
  const calls = [];
  const ctx = {
    ...api, process: { env }, console: { warn() {}, error() {} },
    sendTenantAlertEmail: async (...args) => { calls.push(["tenant", ...args]); return provider; },
    sendActualAssistantNavigatorEmail: async (args) => { calls.push(["aa", args]); return provider; }
  };
  loadSource("../src/services/businessDevelopmentIntakeService.ts", "this.notify = notifyStaff;", ctx);
  const input = {
    tenantSlug: AA, source: "manual_office_entry",
    sourceDetail: "Website Demo Request", customerName: "QA Example", ...overrides
  };
  const result = await ctx.notify({ action: "created_job", job_id: 42, source: input.source }, input);
  return { calls, result };
}
test("AA website demo exclusively uses AA sender and owner inbox", async () => {
  const { calls } = await notify();
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "aa");
  assert.equal(calls[0][1].to, AA_OWNER);
  assert.equal(calls[0][1].heading, "Website Demo Request");
  assert.equal(calls[0][1].ownerNotification, true);
  assert.ok(calls[0][1].lines.includes("Action: Created Navigator job #42"));
});
test("AA demo routing does not depend on Good2Go settings", async () => {
  const { calls } = await notify({}, {});
  assert.equal(calls[0][1].to, AA_OWNER);
});
for (const overrides of [
  { sourceDetail: "Other office entry" },
  { source: "manual_office_email" },
  { source: "universal_outreach_reply" },
  { sourceDetail: "Other office entry", customerEmail: "g2g@example.com" },
]) test("AA non-demo never falls back to G2G: " + JSON.stringify(overrides), async () => {
  const { calls } = await notify(overrides);
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "tenant");
  assert.equal(calls[0][1], AA);
  assert.equal(calls[0][2], AA_OWNER);
});
test("G2G uses established office identity even when customer email is the AA mailbox", async () => {
  const { calls } = await notify({ tenantSlug: G2G, customerEmail: AA_OWNER });
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], "tenant");
  assert.equal(calls[0][1], G2G);
  assert.equal(calls[0][2], "g2g@example.com");
  assert.ok(calls[0][4].includes("Email: " + AA_OWNER));
});
test("G2G fallback and missing-recipient behavior unchanged", async () => {
  const a = await notify({ tenantSlug: G2G }, { ALERT_EMAIL_TO: "fallback@example.com" });
  assert.equal(a.calls[0][2], "fallback@example.com");
  const b = await notify({ tenantSlug: G2G }, {});
  assert.equal(b.calls.length, 0);
  assert.equal(b.result.skipped, true);
});
test("unknown tenant and cross-tenant owner misconfiguration fail closed", async () => {
  for (const [tenantSlug, env] of [
    ["unconfigured", { G2G_GMAIL_TO: "g2g@example.com" }],
    [G2G, { G2G_GMAIL_TO: AA_OWNER.toUpperCase() }],
    [G2G, { ALERT_EMAIL_TO: "support@actualassistance.com" }],
  ]) {
    const { calls, result } = await notify({ tenantSlug }, env);
    assert.equal(calls.length, 0);
    assert.equal(result.ok, false);
  }
});
test("BDI provider rejection remains visible", async () => {
  const { calls, result } = await notify({ sourceDetail: "Other office entry" }, {}, { ok: false, error: "test rejection" });
  assert.equal(calls.length, 1);
  assert.equal(result.ok, false);
});
test("central alert guard isolates both tenant inboxes, including bigint tenant IDs", async () => {
  const sent = [];
  const ctx = {
    ...api, console: {error() {}},
    pool: { query: async (_sql, [id]) => ({ rows: [{slug: id === "9007199254740993" ? AA : id === "1" ? G2G : "unconfigured"}] }) },
    sendAlertEmail: async (...args) => {sent.push(args); return {ok: true};},
    sendSMS: async () => {throw new Error("No SMS expected");}
  };
  loadSource("../src/services/tenantCommunicationService.ts", "this.send = sendTenantAlertEmail;", ctx);
  assert.equal((await ctx.send("9007199254740993", AA_OWNER, "AA", "example")).ok, true);
  assert.equal(sent[0][3].tenantSlug, AA);
  assert.equal(sent[0][3].ownerNotification, true);
  assert.equal((await ctx.send(1, "g2g@example.com", "G2G", "example")).ok, true);
  assert.equal(sent[1][3].tenantSlug, G2G);
  for (const [tenant, recipient] of [[AA, "g2g@example.com"], [AA, AA_OWNER + ",g2g@example.com"], [G2G, AA_OWNER], [G2G, "Name <support@actualassistance.com>"], [3, AA_OWNER]]) {
    assert.equal((await ctx.send(tenant, recipient, "invalid", "example")).ok, false);
  }
  assert.equal(sent.length, 2);
  ctx.sendAlertEmail = async () => ({ok: false, error: "provider rejected"});
  assert.equal((await ctx.send(AA, AA_OWNER, "AA", "example")).ok, false);
});
test("provider acceptance flags reject returned failures, not just thrown errors", () => {
  assert.equal(api.emailProviderAccepted({ok:true}), true);
  for (const result of [null, {}, {ok:false}, {error:"failure"}, {skipped:true}]) assert.equal(api.emailProviderAccepted(result), false);
  assert.equal(api.smsProviderAccepted({sid:"SMtest",status:"queued"}), true);
  for (const result of [null, {}, {sid:""}, {sid:"SMtest",status:"failed"}, {sid:"SMtest",status:"undelivered"}, {sid:"SMtest",status:"canceled"}]) assert.equal(api.smsProviderAccepted(result), false);
});
test("G2G website contact failure does not suppress owner alerts and corporate customer address is allowed", async () => {
  const calls = [], log = [], handlers = {};
  const ctx = {
    process: { env: {ALERT_SMS_TO:"+15550000001", G2G_GMAIL_TO:"g2g@example.com"} },
    pool: { query: async (sql, params) => { log.push({sql,params}); return {rowCount:1,rows:[{id:42}]}; } },
    sendTenantSMS: async (...args) => { calls.push(["sms",...args]); if (args[1] === "+15550000002") throw new Error("simulated customer SMS failure"); return {sid:"SMtest",status:"queued"}; },
    sendAlertEmail: async (...args) => { calls.push(["customer_email",...args]); return {ok:true}; },
    sendTenantAlertEmail: async (...args) => { calls.push(["owner_email",...args]); return {ok:true}; },
  };
  loadSource("../src/routes/leads.ts", "this.register = registerLeadRoutes;", ctx);
  await ctx.register({post(name, handler) {handlers[name]=handler;}});
  const reply = {status:200, code(s){this.status=s;return this;},header(){return this;},send(body){return body;}};
  const body = {name:"QA example",email:AA_OWNER,phone:"+15550000002",zip:"33755",product:"residential roofing"};
  const req = {body, isMultipart:()=>false,headers:{},log:{error(){},warn(){}}};
  await handlers["/lead/contact"](req,reply);
  assert.equal(calls.length,4);
  assert.equal(calls[1][0],"customer_email");
  assert.equal(calls[1][1],AA_OWNER);
  assert.equal(calls[1][4].tenantSlug,G2G);
  assert.equal(calls[3][0],"owner_email");
  assert.equal(calls[3][1],G2G);
  assert.equal(calls[3][2],"g2g@example.com");
  const timeline = log.find(x=>x.sql.includes("insert into timeline_events"));
  const meta = JSON.parse(timeline.params[3]);
  assert.equal(meta.customer_sms.ok,false);
  assert.equal(meta.owner_email.ok,true);
  calls.length=0;log.length=0;
  await handlers["/lead/contact"]({...req,body:{...body,tenant_slug:AA}},reply);
  assert.equal(reply.status,400);
  assert.equal(calls.length,0);
  assert.equal(log.length,0);
});

test("AA proposal reminder preserves Day-7 eligibility and one attempt while recording failures accurately", async () => {
  const now = Date.parse("2026-12-30T15:00:00Z");
  class FixedDate extends Date { static now() { return now; } }
  const source = readFileSync(path.join(__dirname, "../src/services/followupScheduler.ts"), "utf8");
  const snippet = source.slice(source.indexOf("const AA_DEMO_PROPOSAL_REMINDER_KIND"), source.indexOf("async function processJob"));
  const events = [], attempted = [], selectParams = [];
  let response = {ok:true,result:{id:"test-email-id"}};
  const ctx = {
    ...api, Date: FixedDate, console: {log(){},warn(){},error(){}},
    getDeveloperSettingsByTenantSlug: async () => ({alert_email_to:"g2g@example.com"}),
    sendTenantAlertEmail: async (...args) => {
      attempted.push(args);
      if (response instanceof Error) throw response;
      return response;
    },
    pool: { query: async (sql, params) => {
      if (sql.includes("select id")) {
        selectParams.push(params);
        assert.ok(sql.includes("kind in ($3, $4)"));
        return {rowCount:events.some(e=>e[0]===params[0]&&e[1]===params[1]&&params.slice(2).includes(e[2]))?1:0};
      }
      assert.ok(sql.includes("insert into timeline_events"));
      events.push(params);
      return {rowCount:1};
    }}
  };
  vm.runInNewContext(stripTypeScriptTypes(snippet) + "\nthis.remind = maybeSendAaDemoProposalReminder;", ctx);
  const job = {tenant_slug:AA, tenant_id:2, id:100, active_followup_workflow:"demo_completed_follow_up"};
  const day7 = new Date(now-7*86400000).toISOString();
  const before = new Date(now-7*86400000+1).toISOString();
  await ctx.remind(job,before);
  await ctx.remind({...job,tenant_slug:G2G},day7);
  await ctx.remind({...job,active_followup_workflow:"proposal_sent"},day7);
  assert.equal(attempted.length,0);
  await ctx.remind(job,day7);
  assert.equal(attempted.length,1);
  assert.equal(attempted[0][1],AA_OWNER);
  assert.equal(events[0][2],"aa_demo_proposal_reminder_sent");
  assert.equal(JSON.parse(events[0][4]).provider_accepted,true);
  assert.equal(JSON.parse(events[0][4]).provider_message_id,"test-email-id");
  assert.equal(JSON.parse(events[0][4]).stage_changed,false);
  await ctx.remind(job,day7);
  assert.equal(attempted.length,1);
  response = {ok:false,error:"simulated provider failure"};
  await ctx.remind({...job,id:101},day7);
  assert.equal(events[1][2],"aa_demo_proposal_reminder_failed");
  assert.equal(JSON.parse(events[1][4]).provider_accepted,false);
  assert.equal(JSON.parse(events[1][4]).failure_reason,"simulated provider failure");
  await ctx.remind({...job,id:101},day7);
  assert.equal(attempted.length,2,"failed reminders must not start an unapproved retry schedule");
  response = new Error("simulated network failure");
  await ctx.remind({...job,id:102},day7);
  assert.equal(events[2][2],"aa_demo_proposal_reminder_failed");
  assert.equal(JSON.parse(events[2][4]).failure_reason,"simulated network failure");
  assert.deepEqual(Array.from(selectParams[0].slice(2)),["aa_demo_proposal_reminder_sent","aa_demo_proposal_reminder_failed"]);
});

// Corporate SMTP is opt-in and never inferred from customer contact information.
function loadCorporateEmail(envOverrides = {}, resultOverrides = {}) {
  const env = {
    RESEND_API_KEY: "mock-resend",
    EMAIL_FROM: "info@g2groofing.com",
    AA_CORPORATE_SMTP_ENABLED: "true",
    AA_CORPORATE_SMTP_HOST: "smtp.gmail.com",
    AA_CORPORATE_SMTP_PORT: "587",
    AA_CORPORATE_SMTP_USER: AA_OWNER,
    AA_CORPORATE_SMTP_FROM: AA_OWNER,
    AA_CORPORATE_SMTP_PASS: "mock-app-credential",
    ...envOverrides,
  };
  const calls = [];
  const ctx = {
    ...api, AA_OWNER_EMAIL: AA_OWNER, AA_EMAIL_FROM: "Actual Assistant <support@actualassistance.com>",
    AA_REPLY_TO: "support@actualassistance.com", process: {env},
    console: {log(){},error(){}},
    nodemailer: {createTransport(opts) {
      calls.push(["transport",opts]);
      return {
        async sendMail(message) {
          calls.push(["smtp",message]);
          if (resultOverrides.error) throw resultOverrides.error;
          return {accepted:[AA_OWNER],rejected:[],messageId:"mock-smtp-id",...resultOverrides};
        },
        close(){calls.push(["close"]);}
      };
    }},
    fetch: async (_url,opts) => {
      calls.push(["resend",JSON.parse(opts.body)]);
      return {ok:true,json:async()=>({id:"mock-resend-id"})};
    },
  };
  loadSource("../src/services/emailService.ts",
    "this.send = {sendAlertEmail, sendActualAssistantNavigatorEmail, sendCustomerAcknowledgmentEmail};", ctx);
  return {calls, ...ctx.send};
}
test("AA owner transport uses authenticated Gmail with enforced TLS and corporate reply identity", async () => {
  const e = loadCorporateEmail({RESEND_API_KEY:undefined});
  const r = await e.sendAlertEmail(AA_OWNER,"AA owner","body",{tenantSlug:AA,ownerNotification:true});
  assert.equal(r.ok,true);
  assert.equal(r.result.transport,"corporate_gmail_smtp");
  assert.equal(e.calls[0][1].host,"smtp.gmail.com");
  assert.equal(e.calls[0][1].port,587);
  assert.equal(e.calls[0][1].requireTLS,true);
  assert.equal(e.calls[1][1].to,AA_OWNER);
  assert.equal(e.calls[1][1].from,AA_OWNER);
  assert.equal(e.calls[1][1].replyTo,AA_OWNER);
  assert.equal(e.calls.filter(x=>x[0]==="resend").length,0);
  assert.equal(e.calls.filter(x=>x[0]==="close").length,1);
});
test("AA demo owner notice uses Gmail and preserves structured heading", async () => {
  const e = loadCorporateEmail();
  const r = await e.sendActualAssistantNavigatorEmail({to:AA_OWNER,subject:"Demo",heading:"Website Demo Request",lines:["Lead body"],ownerNotification:true});
  assert.equal(r.ok,true);
  assert.match(e.calls[1][1].html,/Website Demo Request/);
  assert.match(e.calls[1][1].text,/Lead body/);
});
test("AA and G2G customer acknowledgments and G2G owner notices remain on branded Resend even with AA customer address", async () => {
  const e = loadCorporateEmail();
  await e.sendActualAssistantNavigatorEmail({to:AA_OWNER,subject:"Customer",heading:"Demo acknowledgment",lines:["Thank you"]});
  await e.sendAlertEmail(AA_OWNER,"G2G customer","body",{tenantSlug:G2G});
  await e.sendAlertEmail("g2g@example.com","G2G owner","body",{tenantSlug:G2G,ownerNotification:true});
  await e.sendCustomerAcknowledgmentEmail(AA_OWNER,"Customer");
  assert.equal(e.calls.length,4);
  assert.ok(e.calls.every(x=>x[0]==="resend"));
  assert.equal(e.calls[0][1].from,"Actual Assistant <support@actualassistance.com>");
  assert.equal(e.calls[0][1].reply_to,"support@actualassistance.com");
  assert.ok(e.calls.slice(1).every(x=>x[1].from==="info@g2groofing.com"));
  assert.ok(e.calls.slice(1).every(x=>x[1].reply_to==="info@g2groofing.com"));
});
test("disabled corporate SMTP preserves prior AA notification route for safe staging and rollback", async () => {
  const e = loadCorporateEmail({AA_CORPORATE_SMTP_ENABLED:undefined,AA_CORPORATE_SMTP_PASS:undefined});
  assert.equal((await e.sendAlertEmail(AA_OWNER,"AA","body",{tenantSlug:AA,ownerNotification:true})).ok,true);
  assert.equal(e.calls.length,1);
  assert.equal(e.calls[0][0],"resend");
});
test("enabled but unqualified corporate identity fails closed without using legacy credentials or Resend", async () => {
  for (const changes of [{AA_CORPORATE_SMTP_PASS:undefined,SMTP_PASS:"legacy"}, {AA_CORPORATE_SMTP_USER:"info@g2groofing.com"}, {AA_CORPORATE_SMTP_FROM:"info@g2groofing.com"}, {AA_CORPORATE_SMTP_HOST:"smtp.office365.com"}]) {
    const e=loadCorporateEmail(changes);
    assert.equal((await e.sendAlertEmail(AA_OWNER,"AA","body",{tenantSlug:AA,ownerNotification:true})).ok,false);
    assert.equal(e.calls.length,0);
  }
  const e=loadCorporateEmail();
  for (const [to,extras] of [["g2g@example.com",{}],[AA_OWNER+",g2g@example.com",{}],[AA_OWNER,{cc:"g2g@example.com"}]]) {
    assert.equal((await e.sendAlertEmail(to,"AA","body",{tenantSlug:AA,ownerNotification:true,...extras})).ok,false);
  }
  assert.equal(e.calls.length,0);
});
test("SMTP rejection or ambiguity is reported without duplicate Resend submission", async () => {
  for (const outcome of [{accepted:[],rejected:[AA_OWNER]},{error:Object.assign(new Error("mock SMTP error"),{code:"EAUTH"})}]) {
    const e=loadCorporateEmail({},outcome);
    const r=await e.sendAlertEmail(AA_OWNER,"AA","body",{tenantSlug:AA,ownerNotification:true});
    assert.equal(r.ok,false);
    assert.ok(r.error);
    assert.equal(e.calls.filter(x=>x[0]==="smtp").length,1);
    assert.equal(e.calls.filter(x=>x[0]==="resend").length,0);
    assert.equal(e.calls.filter(x=>x[0]==="close").length,1);
  }
});
