const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const { join } = require('node:path');

let browser;
before(async () => {
    browser = await chromium.launch({
        executablePath: process.env.CHROMIUM_PATH || undefined,
        headless: true,
        args: ['--no-sandbox'],
    });
});
after(async () => { await browser?.close(); });

const fixture = '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="chat"><div class="mes last_mes" mesid="0"><button class="swipe_left">左</button><div class="mes_block"><div class="mes_text">开场白 1</div></div><button class="swipe_right">右</button></div></div><button id="mes_stop" style="display:none">停止</button></body></html>';
const prefix = '.oojl-greeting-browser-';

async function mount({ legacy = false, mobile = false } = {}) {
    const page = await browser.newPage({ viewport: mobile ? {width:390,height:844} : {width:1200,height:800} });
    await page.route('https://greeting-browser.test/**', route => route.fulfill({contentType:'text/html',body:fixture}));
    await page.goto('https://greeting-browser.test/');
    await page.evaluate(({legacy}) => {
        const swipes = Array.from({length:32}, (_,i) => '# 场景 ' + (i+1) + '\n\n正文段落。'.repeat(100));
        swipes[15] = '# 海边日常\n\n清晨，海风吹过码头。\n\n' +
            '<status>状态栏隐藏文本</status>' +
            '<CG illustration 1><img src="https://invalid.test/image.png">' +
            '<script>window.__executed=1;</script>' +
            '\n\n' + '长文本段落。'.repeat(100) + '结尾秘密词';
        const msg = {mes:swipes[0],swiper_id:0,swipe_id:0,swipes,is_user:false,is_system:false,extra:{}};
        const handlers = new Map();
        const eventSource = {
            on(name, fn) {
                if (!handlers.has(name)) handlers.set(name,new Set());
                handlers.get(name).add(fn);
            },
            removeListener(name,fn) { handlers.get(name)?.delete(fn); },
            async emit(name,...args) {
                for(const fn of [...(handlers.get(name)||[])]) await fn(...args);
            },
        };
        const eventTypes = Object.fromEntries(['CHAT_CHANGED','CHAT_CREATED','MESSAGE_RECEIVED','MESSAGE_SWIPED','CHARACTER_MESSAGE_RENDERED','MESSAGE_DELETED','GENERATION_ENDED','GENERATION_STOPPED'].map(x=>[x,x]));
        const calls = [];
        const ctx = {
            chat:[msg], characters:[{name:'测试角色',avatar:'test.png'}], characterId:0,
            groupId:null, chatId:'123',chatMetadata:{},
            eventSource,eventTypes,swipe:{},
        };
        const apply = async index => {
            assertIndex(index);
            msg.swipe_id = index;
            msg.mes = msg.swipes[index];
            document.querySelector('.mes_text').textContent = msg.mes;
            await eventSource.emit('MESSAGE_SWIPED',0);
        };
        function assertIndex(index) {
            if (index < 0 || index >= swipes.length) throw new Error('Overswipe');
        }
        if (!legacy) {
            ctx.swipe.isAllowed = () => true;
            ctx.swipe.to = async (event,direction,options) => {
                calls.push({type:'direct',direction,index:options.forceSwipeId});
                await apply(options.forceSwipeId);
            };
        }
        for(const dir of ['left','right']) document.querySelector('.swipe_'+dir).addEventListener('click',()=>{
            calls.push({type:'legacy',direction:dir});
            setTimeout(()=>apply(msg.swipe_id+(dir==='left'?-1:1)),30);
        });
        window.testCtx = ctx;
        window.testCalls = calls;
        window.SillyTavern = {getContext:()=>ctx};
        window.toastr = {success:()=>{},warning:message=>{window.lastWarning=message;}};
    },{legacy});
    await page.addStyleTag({path:join(__dirname,'../style.css')});
    await page.addScriptTag({path:join(__dirname,'../index.js'),type:'module'});
    await page.locator(prefix+'launch').waitFor();
    return page;
}

test('32 greetings, cleaned preview, raw toggle, full-text search, expansion, favorite and direct jump', async () => {
    const page = await mount();
    const external = [];
    page.on('request', req=>{if(req.url().includes('invalid.test')) external.push(req.url());});
    try {
        await page.locator(prefix+'launch').click();
        const cards = page.locator(prefix+'card');
        assert.equal(await cards.count(), 32);
        const search = page.locator(prefix+'search');
        await search.fill('结尾秘密词');
        assert.equal(await cards.count(), 1);
        const card = cards.first();
        assert.match(await card.innerText(), /#16/);
        const preview = card.locator(prefix+'text');
        const cleaned = await preview.textContent();
        assert.match(cleaned,/清晨，海风/);
        assert.doesNotMatch(cleaned,/状态栏隐藏文本|<CG|<img|window.__executed/);
        assert.doesNotMatch(cleaned,/结尾秘密词/);
        await card.getByRole('button',{name:'展开全文'}).click();
        assert.match(await preview.textContent(),/结尾秘密词/);
        assert.doesNotMatch(await preview.textContent(),/状态栏隐藏文本/);
        await page.getByLabel('清理代码').uncheck();
        assert.match(await preview.textContent(),/状态栏隐藏文本/);
        await page.getByLabel('清理代码').check();
        await card.getByRole('button',{name:'收藏',exact:true}).click();
        await search.fill('');
        await page.getByRole('button',{name:'☆ 收藏'}).click();
        assert.equal(await cards.count(),1);
        await card.getByRole('button',{name:'选择此开场白'}).click();
        await page.locator(prefix+'overlay').waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>testCtx.chat[0].swipe_id),15);
        assert.deepEqual(await page.evaluate(()=>testCalls),[{type:'direct',direction:'right',index:15}]);
        assert.equal(await page.evaluate(()=>window.__executed),undefined);
        assert.deepEqual(external,[]);
        assert.match(await page.locator(prefix+'launch').innerText(),/16\/32/);
        await page.locator(prefix+'launch').click();
        await page.getByRole('button',{name:'☆ 收藏'}).click();
        assert.equal(await cards.count(),1);
        assert.match(await cards.first().innerText(),/上次选择/);
        await page.keyboard.press('Escape');
        await page.locator(prefix+'overlay').waitFor({state:'detached'});
    } finally { await page.close(); }
});

test('legacy native arrows switch in order and never overswipe', async()=>{
    const page=await mount({legacy:true});
    try {
        await page.locator(prefix+'launch').click();
        await page.locator(prefix+'search').fill('#4');
        await page.locator(prefix+'card').getByRole('button',{name:'选择此开场白'}).click();
        await page.locator(prefix+'overlay').waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>testCtx.chat[0].swipe_id),3);
        assert.deepEqual(await page.evaluate(()=>testCalls.map(x=>x.direction)),['right','right','right']);
        await page.locator(prefix+'launch').click();
        await page.locator(prefix+'search').fill('#1');
        await page.locator(prefix+'card').getByRole('button',{name:'选择此开场白'}).click();
        await page.locator(prefix+'overlay').waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>testCtx.chat[0].swipe_id),0);
        assert.deepEqual(await page.evaluate(()=>testCalls.map(x=>x.direction)),['right','right','right','left','left','left']);
    } finally {await page.close();}
});

test('mobile single column, preview settings, and read-only chat protection', async()=>{
    const page=await mount({mobile:true});
    try {
        await page.evaluate(()=>testCtx.chat.push({is_user:true,mes:'继续'}));
        await page.locator(prefix+'launch').click();
        const list=page.locator(prefix+'list');
        assert.equal((await list.evaluate(e=>getComputedStyle(e).gridTemplateColumns)).split(' ').length,1);
        assert.match(await page.locator(prefix+'status').innerText(),/仅浏览/);
        assert.equal(await page.getByRole('button',{name:'选择此开场白'}).first().isDisabled(),true);
        await page.getByLabel('预览长度').selectOption('150');
        assert.ok(Array.from(await page.locator(prefix+'text').first().textContent()).length<=151);
        await page.evaluate(async()=>{testCtx.chatId='456';await testCtx.eventSource.emit('CHAT_CHANGED');});
        await page.locator(prefix+'overlay').waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>testCalls.length),0);
    } finally {await page.close();}
});
