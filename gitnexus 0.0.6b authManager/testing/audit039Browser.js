// Browser checks run only against the disposable server created by audit039.js.
const assert=require('node:assert/strict');
const {chromium,expect}=require('@playwright/test');
const {password,day,unique}=require('./marketplace');
const {check}=require('./pilotChecks');

async function visit(origin,user,run) {
  const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || undefined});
  try {
    const context=await browser.newContext({baseURL:origin,viewport:{width:1366,height:900}});
    context.setDefaultTimeout(10000);
    await context.route('**/*',route=>new URL(route.request().url()).origin===origin ? route.continue() : route.abort());
    const page=await context.newPage();
    await page.goto('/pages/login.html');
    await page.getByLabel('Username or email').fill(user.username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button',{name:'Log in'}).click();
    if (user.username==='DemoAdmin') {
      await expect(page.locator('.admin-main')).toBeVisible();
      await page.goto('/pages/account.html');
    }
    await expect(page.locator('#username')).toHaveText(user.username);
    await run(page,context);
  } finally { await browser.close(); }
}

const section=(page,name)=>page.getByRole('link',{name,exact:true}).click();
module.exports=function browserChecks(probe){
  probe('A13',async({market,api,origin,owner},compare)=>{
    const site=await market.publish(owner,{pricing_model:'hybrid',pricing:{flat_daily:100,cpm:2}});
    await visit(origin,owner,async (a,context)=>{
      await section(a,'Platforms');
      const b=await context.newPage();
      await b.goto('/pages/account.html#platforms');
      for (const page of [a,b]) {
        await page.getByText('Edit rates',{exact:true}).click();
        await expect(page.locator('#owner-list [name="price_flat_daily"]')).toHaveValue(/^100(\.00)?$/);
      }
      async function save(page,key,value){
        await page.locator('#owner-list [name="'+key+'"]').fill(value);
        const done=page.waitForResponse(r=>r.request().method()==='PUT' && r.url().endsWith('/pricing'));
        await page.getByRole('button',{name:'Save rates'}).click();
        return (await done).status();
      }
      assert.equal(await save(a,'price_flat_daily','120'),200);
      const status=await save(b,'price_cpm','3');
      const [now]=await check(api('platforms/search?ids='+site.id));
      // Reject the stale form or merge only the changed field.
      compare({status,fixed:now.pricing.rate,cpm:now.pricing.metricRate},
        status===409 ? {status:409,fixed:120,cpm:2} : {status:200,fixed:120,cpm:3});
    });
  });
  probe('A14',async({market,api,origin,owner,buyer},compare)=>{
    const site=await market.publish(owner);
    const draft=await check(api('campaigns/drafts',buyer.token,{title:unique('First'),currency:'EUR',budget_total:100,
      objective:'traffic',start_date:day(1),end_date:day(30),
      selection:[{id:site.id,format:'native',platform_version:1}]}),201);
    await visit(origin,buyer,async page=>{
      await section(page,'Campaigns');
      await expect(page.locator('#chosen')).toContainText(site.name);
      await page.locator('#new-campaign').click();
      const form=page.locator('#campaign-form');
      const title=unique('Second');
      await form.getByLabel('Campaign name').fill(title);
      await form.getByLabel('Total budget').fill('100');
      await form.getByLabel('Currency').selectOption('EUR');
      await form.getByLabel('Start date').fill(day(1));
      await form.getByLabel('End date').fill(day(20));
      await expect(page.locator('#chosen article')).toHaveCount(0);
      await section(page,'Profile');
      await section(page,'Campaigns');
      await expect(page.locator('#campaigns')).not.toHaveAttribute('inert','');
      await expect(form.getByLabel('Campaign name')).toHaveValue(title);
      const saved=page.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/campaigns/drafts'));
      await page.locator('#save-campaign').click();
      assert.equal((await saved).status(),201);
      const all=await check(api('campaigns/drafts',buyer.token));
      compare({first:all.find(d=>d.id===draft.id).selection.items.length,
        second:all.find(d=>d.title===title).selection.items.length},{first:1,second:0});
    });
  });
  probe('A15',async({market,api,origin,owner},compare)=>{
    const first=await market.publish(owner);
    await market.publish(owner);
    await market.publish(owner);
    await check(api('platforms/'+first.id+'/status',owner.token,{action:'pause'}));
    await visit(origin,owner,async page=>{
      await section(page,'Platforms');
      await expect(page.locator('#platform-capacity')).toContainText('3 of 3 platforms');
      const card=page.locator('#owner-list article').filter({hasText:first.name});
      await expect(card).toContainText('New orders paused');
      const retire=await card.getByRole('button',{name:/archive|remove|delete|retire/i}).count();
      const disabled=await page.locator('#add-platform').isDisabled();
      // Confirm the service can release this slot with no open orders.
      await check(api('platforms/'+first.id,owner.token,undefined,'DELETE'));
      const {capacity}=await api('platforms?page=1',owner.token);
      compare({full:disabled,canRetire:retire>0,after:capacity.platforms_used},{full:true,canRetire:true,after:2});
    });
  });
  probe('A17',async({api,origin,owner,admin},compare)=>{
    const name=unique('Listing');
    const site=await check(api('platforms',owner.token,{name,url:'https://example.com/'+name,type:'website',
      audience_size:500,ad_formats:{supports_native:true},currency:'EUR',pricing_model:'cpm',pricing:{cpm:10}}),201);
    await check(api('platforms/'+site.id+'/submit-moderation',owner.token,{}));
    await visit(origin,{username:'DemoAdmin'},async page=>{
      await section(page,'Review');
      const card=page.locator('#review-list article').filter({hasText:name});
      const notes=card.getByLabel('Feedback for the owner');
      const approve=card.getByRole('button',{name:'Approve',exact:true});
      const queue=async()=> (await check(api('platforms/moderation/pending?page=1',admin))).data
        .some(p=>p.platform_id===site.id);
      await card.getByRole('button',{name:'Request changes'}).click();
      assert.equal(await notes.evaluate(el=>el.validity.customError),true);
      assert.equal(await queue(),true);
      // The next button has different validation rules. Wait for either
      // native validation or submit before checking the persisted state.
      await page.evaluate(()=>{
        for (const type of ['invalid','submit']) {
          document.addEventListener(type,()=>{ window.auditDecisionEvent=type; },{capture:true,once:true});
        }
      });
      await approve.click();
      const event=await page.evaluate(()=>window.auditDecisionEvent);
      assert.ok(['invalid','submit'].includes(event));
      if (event==='submit') await expect(card).toHaveCount(0);
      const pending=await queue();
      if (pending) {
        // Clearing the text by hand resets the native validation error.
        await notes.fill('x');
        await notes.fill('');
        await approve.click();
        await expect(card).toHaveCount(0);
        assert.equal(await queue(),false);
      }
      compare({event,pending},{event:'submit',pending:false});
    });
  });
};
