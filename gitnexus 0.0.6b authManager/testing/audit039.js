// Opt-in diagnostics for the 0.0.39 baseline. The expected behavior is
// specified independently of the observed result. No production DB or mail.
const assert = require('node:assert/strict');
const {isDeepStrictEqual} = require('node:util');
const {start,stop,database} = require('./app');
const {marketplace,day,unique,password} = require('./marketplace');
const {check,login} = require('./pilotChecks');
const {reserve} = require('./reservations');
const {approvedBooking,setWindow} = require('./publications');
const {confirmedPlacement} = require('./reports');
const {addResult} = require('./results');
const {approveObject} = require('./adObjects');

const scenarios=[];
const probe=(id,fn)=>scenarios.push({id,fn});
const tasks=async(api,user)=> (await check(api('campaigns/tasks',user.token))).map(t=>[t.action,t.due_on]);
const bookPath=item=>'campaigns/bookings/'+item.id;
const card=async(api,user,item)=>(await check(api('campaigns/bookings?id='+item.id,user.token)))[0];
const request='campaigns/requests';
const drafts='campaigns/drafts';
const choice=id=>({id,format:'native',platform_version:1});
const cpm=(id,rate=10)=>({...choice(id),model:'cpm',currency:'EUR',rate});
const brief=()=>({title:unique('Plan'),currency:'EUR',budget_total:100,objective:'traffic',
  start_date:day(1),end_date:day(30)});

probe('A01',async({api,owner,admin},compare)=>{
  const name=unique('Listing');
  const site=await check(api('platforms',owner.token,{name,url:'https://example.com/'+name,type:'website',
    audience_size:500,ad_formats:{supports_native:true},currency:'EUR',pricing_model:'cpm',pricing:{cpm:10}}),201);
  const path='platforms/'+site.id;
  const decision='platforms/moderation/'+site.id;
  await check(api(path+'/submit-moderation',owner.token,{}));
  const queue=async()=> (await check(api('platforms/moderation/pending?page=1',admin))).data
    .find(p=>p.platform_id===site.id);
  const original=await queue();
  assert.ok(original);
  const oldDecision={decision:'approved'};
  await check(api(decision,admin,{decision:'requires_changes',notes:'Clarify the listing name'}));
  await check(api(path,owner.token,{name:name+' revised'},'PUT'));
  await check(api(path+'/submit-moderation',owner.token,{}));
  assert.equal((await queue()).name,name+' revised');
  const old=await api(decision,admin,oldDecision);
  compare({status:old.status,stillPending:Boolean(await queue())},{status:409,stillPending:true});
});

probe('A02',async({api,market,buyer,owner,admin},compare)=>{
  const item=await reserve(api,buyer,owner,await market.publish(owner));
  const path='campaigns/settlement/';
  const {id}=await check(api(path+item.id,buyer.token,{action:'open',case_id:null,note:'Check delivery'}),201);
  const review=path+'reviews/'+item.id;
  const before=await check(api(review,admin));
  await check(api(path+item.id,owner.token,{action:'statement',case_id:id,note:'Additional delivery records'}),201);
  const updated=await check(api(review,admin));
  assert.equal(updated.cases[0].statements.length,before.cases[0].statements.length+1);
  const stale=await api(review,admin,{case_id:id,revision:before.revision,outcome:'failed',
    amount:0,fault:'publisher',note:'Ruling prepared before the statement'});
  compare({revisionChanged:before.revision!==updated.revision,status:stale.status},{revisionChanged:true,status:409});
});

probe('A03',async({api,market,buyer,owner},compare)=>{
  const item=await confirmedPlacement(database,market,buyer,owner,{responseDays:1});
  // Yesterday's confirmation leaves one day for the report.
  await database.run("UPDATE booking_publications SET submitted_at=$2,reviewed_at=$3 WHERE booking_id=$1",
    [item.id,day(-1)+'T10:00:00Z',day(-1)+'T12:00:00Z']);
  const {reminders}=require('../backend/services/campaign/accountTasks');
  const remindersForReport=async()=> (await database.all(
    "SELECT action FROM ("+reminders+") r WHERE user_id=$1 AND booking_id=$2 AND action='report_submit'",
    [owner.id,item.id])).length;
  const initial=await tasks(api,owner);
  assert.equal(await remindersForReport(),1);
  assert.deepEqual(initial,[['report_submit',day(0)]]);
  const path='campaigns/execution/'+item.id;
  const {publication_id,previous_id,start_date}=await api(path,buyer.token);
  await check(api(path,buyer.token,{publication_id,previous_id,start_date,kind:'issue',note:'Please check the link'}),201);
  const after=await tasks(api,owner);
  const booking=await card(api,owner,item);
  assert.equal(booking.obligation,'submit_report');
  assert.equal(booking.settlement_due,day(0));
  assert.equal(booking.report_status,'ready');
  compare({respond:after.some(([t])=>t==='publication_respond'),
    reportDue:after.some(([t,d])=>t==='report_submit' && d===day(0)),reminders:await remindersForReport()},
    {respond:true,reportDue:true,reminders:1});
});

probe('A04',async({api,market,buyer,owner},compare)=>{
  const site=await market.publish(owner);
  const item=await reserve(api,buyer,owner,site,9,3,'native',{materialDays:3});
  const base=bookPath(item);
  const {id}=await check(api(base+'/changes',buyer.token,{kind:'reschedule',start_date:day(12),previous_id:null}),201);
  await check(api('platforms/'+site.id+'/pricing',owner.token,{minimum_duration_days:4},'PUT'));
  const current=await card(api,owner,item);
  const pending=await tasks(api,owner);
  const result=await api(base+'/decision',owner.token,{change_id:id,decision:'approved'});
  assert.ok([400,409].includes(result.status));
  compare({offersApproval:current.can_reschedule && pending.some(([t])=>t==='change_reschedule'),
    blocked:Boolean(current.pending.blocked_reason)}, {offersApproval:false,blocked:true});
});

probe('A05',async({api,market,buyer,owner},compare)=>{
  const channel=unique('News');
  const submit=async(host,suffix)=>{
    const item=await approvedBooking(market,buyer,owner,false,
      {platform:{type:'telegram_channel',url:'https://'+host+'/'+channel+suffix}});
    await setWindow(database,item);
    return (await api(bookPath(item)+'/publication',owner.token,{previous_id:null,
      creative_version:1,publication_url:'https://t.me/AnotherChannel/77'})).status;
  };
  compare({canonical:await submit('t.me','One'),alias:await submit('telegram.dog','Two')},
    {canonical:400,alias:400});
});

probe('A06',async({api,market,owner,buyer},compare)=>{
  const first=await market.publish(owner), second=await market.publish(owner);
  const {id}=await check(api(drafts,buyer.token,brief()),201);
  await approveObject(api,buyer.token,id);
  const selected=await check(api(drafts+'/'+id+'/selection',buyer.token,
    {revision:0,add:[choice(first.id),choice(second.id)]}));
  await check(api('platforms/'+second.id+'/pricing',owner.token,{minimum_budget:90,currency:'EUR'},'PUT'));
  const sent=await api(request,buyer.token,{campaignId:id,selection_revision:selected.revision,
    object_version:1,platforms:[cpm(first.id),cpm(second.id)]});
  const [current]=await check(api(drafts,buyer.token));
  compare({status:sent.status,requests:current.requested.length,saved:current.selection.items.length},
    {status:409,requests:0,saved:2});
});

probe('A07',async({api,market,owner,buyer},compare)=>{
  const item=await addResult(database,market,buyer,owner,{impressions:100,clicks:10,conversions:1});
  const path='campaigns/reputation/'+item.id;
  await check(api(path,buyer.token,{score:4,owner_score:5,body:'Delivered'}),201);
  await check(api(path,owner.token,{score:2,body:'Late response'}),201);
  assert.equal((await check(api(path,buyer.token))).received.can_report,true);
  await check(api('platforms/'+item.siteId,owner.token,undefined,'DELETE'));
  const [entry]=await check(api('campaigns/reputation/history?id='+item.id,buyer.token));
  const booking=await card(api,buyer,item);
  const received=await api(path,buyer.token);
  compare({scoreStillCounts:entry.rating?.included,reviewPanel:booking.feedback_enabled,
    reportAvailable:Boolean(received.data?.received?.can_report)},
    {scoreStillCounts:true,reviewPanel:true,reportAvailable:true});
});

probe('A08',async({api,market,owner,buyer},compare)=>{
  const item=await addResult(database,market,buyer,owner,{impressions:100,clicks:20,conversions:3},{budget:40.25,volume:1000});
  const other=await market.publish(owner);
  const read=async()=> (await check(api(drafts,buyer.token)))[0];
  const before=await read();
  assert.equal(before.budget_remaining,'0.00');
  assert.equal(before.can_close,true);
  const [preview]=await check(api(drafts+'/'+item.campaignId+'/availability',buyer.token,{platforms:[other.id]}));
  const sent=await api(request,buyer.token,{campaignId:item.campaignId,object_version:1,platforms:[cpm(other.id)]});
  compare({preview:preview.budget_status,status:sent.status,canClose:(await read()).can_close},
    {preview:'insufficient',status:409,canClose:true});
});

probe('A09',async({api,market,owner,buyer},compare)=>{
  const {campaignId}=await reserve(api,buyer,owner,await market.publish(owner),5,1,'native',{budget:40.26,volume:1000});
  const first=await market.publish(owner);
  const send=id=>check(api(request,buyer.token,{campaignId,object_version:1,platforms:[cpm(id,id===first.id?10:12)]}),201);
  const [source]=await send(first.id);
  await check(api(request+'/'+source.id,owner.token,{status:'declined'}));
  const site=await market.publish(owner,{pricing:{cpm:12}});
  const options=await check(api(drafts+'/'+campaignId+'/replacements/'+source.id,buyer.token));
  const option=options.options.find(o=>o.id===site.id);
  assert.equal(option.budget_remaining,'0.01');
  const [other]=await send(site.id);
  const route=request+'/'+other.id;
  await check(api(route,owner.token,{status:'accepted'}));
  const terms=await check(api(route+'/proposals',buyer.token,
    {previous_id:null,start_date:day(9),end_date:day(9),volume:1}),201);
  const placed=await check(api(route+'/book',owner.token,{proposal_id:terms.id}),201);
  compare({blocked:option.blocked,volume:option.volume,booked:Number(placed.agreed_price)},
    {blocked:null,volume:1,booked:0.01});
});

// Policy candidate. The existing reliability sample deliberately excludes this event.
probe('A10',async({api,market,owner,buyer},compare)=>{
  const item=await addResult(database,market,buyer,owner,{impressions:100,clicks:20,conversions:3},{materialDays:2});
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',[item.id,day(-2)+'T12:00:00Z']);
  await database.run('UPDATE booking_publications SET submitted_at=$2 WHERE booking_id=$1',[item.id,day(-1)+'T12:00:00Z']);
  const [entry]=await check(api('campaigns/reputation/history?id='+item.id,owner.token));
  const proof=entry.events.find(e=>e.metric==='proof');
  assert.equal(proof.actual,proof.due);
  compare({counted:proof.counted,result:proof.result},{counted:true,result:'on_time'});
});

probe('A11',async({api,buyer},compare)=>{
  const address=buyer.username+'@EXAMPLE.COM';
  const signed=await api('users/login',null,{usernameOrEmail:address,password});
  const other=await api('users/register',null,{username:unique('Alternate'),email:address,password});
  compare({login:signed.status,duplicate:other.status===201},{login:200,duplicate:false});
});

probe('A12',async({api,market,owner,buyer,origin,admin},compare)=>{
  const item=await reserve(api,buyer,owner,await market.publish(owner),5,3,'banner');
  const path=bookPath(item)+'/creative';
  const picture=await require('sharp')({create:{width:120,height:60,channels:3,background:'#274e81'}}).png().toBuffer();
  const upload=new FormData();
  const fields={revision:0,action:'submit',headline:'Travel',body:'City walks',cta:'Join',
    landing_url:'https://example.com/guide',media:'replace'};
  for (const [k,v] of Object.entries(fields)) upload.append(k,v);
  upload.append('files',new Blob([picture],{type:'image/png'}),'poster.png');
  const saved=await fetch(origin+'/api/'+path,{method:'PUT',body:upload,headers:{Authorization:'Bearer '+buyer.token}});
  assert.equal(saved.status,200);
  await check(api(path+'/review',owner.token,{revision:1,decision:'approved'}));
  const [approved]=(await api(path,owner.token)).data;
  assert.equal(approved.files.length,1);
  await check(api('campaigns/settlement/'+item.id,buyer.token,{action:'open',case_id:null,note:'Check approved image'}),201);
  const review=await check(api('campaigns/settlement/reviews/'+item.id,admin));
  const version=review.evidence.ads.find(ad=>ad.status==='approved');
  assert.ok(version);
  compare({filesInCase:version.files?.length ?? 0},{filesInCase:1});
});

probe('A16',async({api,market,owner,buyer},compare)=>{
  const item=await reserve(api,buyer,owner,await market.publish(owner),5,1,'native',{materialDays:2});
  const path=bookPath(item)+'/creative';
  const send=(revision,headline)=>check(api(path,buyer.token,{action:'submit',revision,headline,
    body:'Walk the old town',cta:'Join',landing_url:'https://example.com/guide'},'PUT'));
  await send(0,'City guide');
  // Simulate crossing midnight after an on-time first delivery. Review and
  // resubmission both happen the next day, before the placement starts.
  await setWindow(database,item,1);
  await database.run('UPDATE booking_creatives SET submitted_at=$2 WHERE booking_id=$1',
    [item.id,day(-1)+'T12:00:00Z']);
  const missing=async()=>Boolean(await database.get(
    "SELECT 1 FROM booking_execution_events WHERE booking_id=$1 AND kind='material_late'",[item.id]));
  assert.equal(await missing(),false);
  await check(api(path+'/review',owner.token,
    {revision:1,decision:'changes_requested',comment:'Adjust title'}));
  await send(2,'Old town guide');
  const current=await check(api(path,owner.token));
  assert.equal(current.length,2);
  compare({reportedMissing:await missing()},{reportedMissing:false});
});

if (process.argv.includes('--browser')) require('./audit039Browser')(probe);

async function main(){
  const filter=process.argv.slice(2).filter(arg=>!['--strict','--browser'].includes(arg));
  for (const id of filter) {
    if (!scenarios.some(s=>s.id===id)) throw new Error('Unknown case '+id+' (A13–A15 and A17 require --browser)');
  }
  const selected=filter.length ? scenarios.filter(s=>filter.includes(s.id)) : scenarios;
  let errors=0, differences=0;
  try {
    const origin=await start();
    const market=marketplace(origin);
    const {api}=market;
    for (const {id,fn} of selected) {
      try {
        const owner=await market.member('Owner'),buyer=await market.member('Buyer');
        const admin=await login(api,'DemoAdmin');
        let checked=false;
        await fn({market,api,owner,buyer,admin,origin},(observed,expected)=>{
          checked=true;
          const ok=isDeepStrictEqual(observed,expected);
          if (!ok) differences++;
          console.log(id,ok?'MATCH':'DIFF',JSON.stringify({observed,expected}));
        });
        assert.ok(checked);
      } catch (error) {
        errors++;
        console.error(id,'ERROR',error);
      }
    }
  } finally { await stop(); }
  console.log('AUDIT',JSON.stringify({cases:selected.length,differences,errors}));
  if (errors || (differences && process.argv.includes('--strict'))) process.exitCode=1;
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
