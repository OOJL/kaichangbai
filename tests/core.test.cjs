const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { join } = require('node:path');

const source = fs.readFileSync(join(__dirname,'../index.js'),'utf8');
function setup({ legacy = false } = {}) {
    const swipes = Array.from({length:32}, (_,i)=>'Greeting '+(i+1));
    const msg = {mes:swipes[0],swipe_id:0,swipes,is_user:false,is_system:false,extra:{}};
    const calls = [];
    const listeners = new Set();
    const ctx = {chat:[msg],characters:[{name:'Test',avatar:'test.png'}],characterId:0,
        chatId:'demo',groupId:null,chatMetadata:{},
        eventTypes:{MESSAGE_SWIPED:'swipe'},eventSource:{on:(n,f)=>listeners.add(f),removeListener:(n,f)=>listeners.delete(f)},
        swipe:{}};
    const apply = index => {
        assert.ok(index>=0 && index<swipes.length,'native path must never overswipe');
        msg.swipe_id=index; msg.mes=swipes[index];
        for(const f of listeners) f(0);
    };
    if (!legacy) {
        ctx.swipe.isAllowed=()=>true;
        ctx.swipe.to=async (_,direction,opts)=>{calls.push(opts.forceSwipeId);assert.equal(opts.forceMesId,0);apply(opts.forceSwipeId);};
    }
    const arrows = {
        left:{isConnected:true,getClientRects:()=>[1],click(){calls.push('left');apply(msg.swipe_id-1);}},
        right:{isConnected:true,getClientRects:()=>[1],click(){calls.push('right');apply(msg.swipe_id+1);}},
    };
    const messageNode={querySelector:s=>s.endsWith('left')?arrows.left:arrows.right};
    const sandbox=vm.createContext({
        console, setTimeout, clearTimeout,
        document:{readyState:'loading',addEventListener(){},querySelector:s=>s.startsWith('#chat')?messageNode:null},
        getComputedStyle:()=>({display:'block',visibility:'visible',pointerEvents:'auto'}),
        localStorage:{getItem:()=>null,setItem(){}},SillyTavern:{getContext:()=>ctx},
    });
    vm.runInContext(source+'\n;globalThis.api={getState,selectGreeting,canSelect,excerpt,fingerprint,titleOf};',sandbox);
    return {ctx,msg,calls,api:sandbox.api,listeners};
}

test('current first-message swipes are authoritative and snapshot is independent',()=>{
    const {api,msg,ctx}=setup();
    const state=api.getState();
    assert.equal(state.swipes.length,32);
    assert.equal(state.current,0);
    assert.equal(state.writable,true);
    msg.swipes[0]='edited';
    assert.equal(state.swipes[0],'Greeting 1');
    ctx.chat.push({is_user:true,mes:'hello'});
    assert.equal(api.getState().writable,false);
    ctx.groupId='group';
    assert.equal(api.getState(),null);
});

test('direct jump selects exactly one native target, including first and last',async()=>{
    const {api,msg,calls}=setup();
    await api.selectGreeting(api.getState(),31);
    assert.equal(msg.swipe_id,31);
    await api.selectGreeting(api.getState(),0);
    assert.equal(msg.swipe_id,0);
    assert.deepEqual(calls,[31,0]);
});

test('legacy native arrows stay in bounds, wait for completion, and clean up listeners',async()=>{
    const {api,msg,calls,listeners}=setup({legacy:true});
    await api.selectGreeting(api.getState(),3);
    assert.equal(msg.swipe_id,3);
    await api.selectGreeting(api.getState(),0);
    assert.equal(msg.swipe_id,0);
    assert.deepEqual(calls,['right','right','right','left','left','left']);
    assert.equal(listeners.size,0);
});

test('selection rejects history, changed chat, invalid target and modified greeting',async()=>{
    const {api,msg,ctx,calls}=setup();
    let state=api.getState();
    await assert.rejects(()=>api.selectGreeting(state,32),/编号无效/);
    msg.swipes[2]='edited';
    await assert.rejects(()=>api.selectGreeting(state,2),/已经变化/);
    state=api.getState();
    ctx.chatId='different';
    await assert.rejects(()=>api.selectGreeting(state,2),/已经变化/);
    ctx.chatId='demo';
    ctx.chat.push({is_user:true});
    await assert.rejects(()=>api.selectGreeting(state,2),/已经变化/);
    ctx.chat.pop();
    ctx.chatMetadata.tainted=true;
    assert.equal(api.getState().writable,false);
    assert.deepEqual(calls,[]);
});

test('preview keeps Chinese and Unicode characters intact; fingerprints stable',()=>{
    const {api}=setup();
    assert.equal(api.excerpt('海边🙂清晨',3),'海边🙂…');
    assert.equal(api.excerpt('海边',3),'海边');
    assert.equal(api.titleOf('\n  海边日常\n清晨',0),'海边日常');
    assert.equal(api.fingerprint('同一个开场白'),api.fingerprint('同一个开场白'));
    assert.notEqual(api.fingerprint('开场白1'),api.fingerprint('开场白2'));
});
