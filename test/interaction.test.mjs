import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import vm from 'node:vm';
import test from 'node:test';
import assert from 'node:assert/strict';

const html=readFileSync(new URL('../public/index.html',import.meta.url),'utf8');
const script=html.match(/<script>([\s\S]*?)<\/script>/)[1];
function block(start,end){
  const i=script.indexOf(start),j=script.indexOf(end,i+1);
  assert.ok(i>=0 && j>i,start);
  return script.slice(i,j);
}
test('inline script parses and matches the content security policy',()=>{
  new vm.Script(script);
  assert.ok(html.includes("script-src 'sha256-"+createHash('sha256').update(script).digest('base64')+"'"));
});
test('axis defaults and saved settings across iPhone, iPad, Mac and web',()=>{
  for (const [app,device,saved,expected] of [[true,'iPhone',null,true],[true,'iPhone','side',false],[true,'Mac',null,false],[false,'iPhone',null,false],[false,'','up',true],[true,'Mac','up',true],[true,'iPad',null,false]]){
    let actual;
    vm.runInNewContext(block('let preferredAxis;', 'syncDeckSettings();'), {IN_APP:app, document:{documentElement:{dataset:{device}}},localStorage:{getItem:()=>saved},SWIPE_KEY:'axis',setVertical(v){actual=v}});
    assert.equal(actual,expected);
  }
});
test('native audio defaults on with individual cue limits and mute',()=>{
  const events=[];
  let time=0;
  vm.runInNewContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+
    "sfx.play('typing');sfx.set(true);sfx.play('tick');sfx.play('swipe');sfx.play('correct');sfx.play('burst');advance();sfx.play('finale');sfx.set(false);advance();sfx.play('flight');",{
      IN_APP:true,document:{hidden:false,documentElement:{dataset:{soundBank:'1'}}},performance:{now:()=>time},advance(){time+=800},
      localStorage:{getItem:k=>k==='yapstats-sound'?'on':null},toApp:e=>events.push(e.name||e.type)
    });
  assert.deepEqual(events,['typing','tick','swipe','correct','burst','finale','stopCues']);
});
test('web plays the first cue after decode and stops on mute',async()=>{
  let created=0,played=0,stopped=0;
  const node=()=>({connect(next){return next},gain:{},start(){played++},stop(){stopped++}});
  class Context{
    constructor(){created++}
    state='running';createGain=node;createBufferSource=node;createOscillator=node;
    decodeAudioData(){return Promise.resolve({})}
    suspend(){return Promise.resolve()}
  }
  const ctx=vm.createContext({IN_APP:false,AudioContext:Context,atob,document:{hidden:false},performance:{now:()=>500}});
  vm.runInContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+"sfx.wake();sfx.play('correct');",ctx);
  assert.equal(created,1);
  // No additional gesture should be needed.
  assert.equal(played,0);
  await new Promise(resolve=>setImmediate(resolve));
  vm.runInContext("sfx.set(false)",ctx);
  assert.equal(played,1);assert.equal(stopped,1);
});
test('conversation filtering, pagination, names with accents, safe labels and clearing a selection',()=>{
  const rows={children:[],append(el){this.children.push(el)},replaceChildren(){this.children=[]},querySelectorAll(){return this.children}};
  const els={threadRows:rows,threadFilter:{value:''},threadSelect:{value:'',replaceChildren(opt){this.value=opt.value}},openThread:{},threadCount:{}};
  const threads=Array.from({length:68},(_,i)=>({label:'Group '+i}));threads.push({label:'Zöe <family>'});
  const run=()=>vm.runInNewContext(block('function filterThreads()', 'function chooseInstagramThread')+'filterThreads()',{
    instagramArchive:{threads},$:id=>els[id],Option:class{constructor(label,value){this.value=value}},count:n=>String(n),
    tag:(type,cls,text)=>({text,dataset:{},setAttribute(){},addEventListener(){}})
  });
  run();assert.equal(rows.children.length,31);assert.equal(els.openThread.disabled,true);
  els.threadFilter.value='family zoe';run();assert.equal(rows.children[0].text,'Zöe <family>');assert.equal(els.threadSelect.value,'68');
  els.threadFilter.value='missing';run();assert.equal(rows.children.length,0);assert.equal(els.openThread.disabled,true);
});
test('release, cancellation, sideways peek and reversal do not skip cards',()=>{
  for (const [dx,dy,type,want] of [[90,-39,'pointerup',2],[0,-80,'pointerup',3],[0,80,'pointerup',1],[0,-120,'pointercancel',2],[1,0,'pointerup',2]]){
    let result;
    const ctx={drag:{id:1,start:0,startY:0,lastAt:0,index:2,velocity:0,moved:true},edgeCard:null,deckAxis:()=>[dy,dx],stripView:{clientWidth:390,classList:{remove(){}}},performance:{now:()=>200},clamp:(n,min,max)=>Math.max(min,Math.min(max,n)),state:{index:2},go:index=>{result=index},event:{pointerId:1,type}};
    vm.runInNewContext(block('function finishDrag(event)',"stripView.addEventListener('dragstart'")+'finishDrag(event)',ctx);
    assert.equal(result,want);
  }
});
test('gem previews use the device total and handle single gems and unlocks',()=>{
  for (const total of [8,10]) {
    const goal=vm.runInNewContext(block('var LOOKS =','const RW_ICONS')+block('function styleGoal','function lookTrack')+'styleGoal',{GEMS:{length:total}});
    assert.equal(goal(0).label,'Rainbow foil cards');
    assert.equal(goal(2).hint,'1 more gem to unlock');
    assert.equal(goal(3,2).label,'Rainbow foil unlocked');
    assert.equal(goal(3).label,'Midnight cards');
    assert.equal(goal(6).left,total-6);
    assert.equal(goal(total).label,'Gold unlocked');
    assert.doesNotMatch(html,/Town Crier|Earn it to move the bar/);
  }
});
test('repeated close requests schedule a single dismissal',()=>{
  let closes=0,animations=0;
  const sheet={open:true,animate(){animations++;return this.motion={}},close(){closes++}};
  vm.runInNewContext(block('function closeRewards()', '// The gem reveal closed')+'closeRewards();closeRewards();',{rw:{sheet},reducedMotion:{matches:false}});
  sheet.motion.onfinish();
  assert.equal(animations,1);assert.equal(closes,1);
});

function deckWheel(index) {
  const state={index};
  let listener;
  const viewer={addEventListener(type,handler,options) {
    assert.equal(type,'wheel');
    assert.equal(options.passive,false);
    listener=handler;
  }};
  vm.runInNewContext(block('const wheelSwipe =','function continueNavigation()'),{
    $:id=>id==='viewer'?viewer:null, state, drag:null, requestedIndex:null, settle:null,
    clearTimeout, nudgeTimer:null, lastSlide:()=>4, moveBy:direction=>{state.index+=direction}
  });
  return {state, scroll(timeStamp,deltaY,deltaX=0,extra={}) {
    let captured=false;
    listener({timeStamp,deltaY,deltaX,deltaMode:0,cancelable:true,preventDefault(){captured=true},...extra});
    return captured;
  }};
}
test('viewer consumes a vertical trackpad gesture once and accepts a deliberate reversal',()=>{
  const {state,scroll}=deckWheel(1);
  for (const [i,delta] of [14,23,45,33,18,8,3,1].entries()) assert.ok(scroll(500+i*12,delta,1));
  assert.equal(state.index,2);
  assert.ok(scroll(620,-42));
  assert.equal(state.index,1);
  assert.ok(scroll(1200,-2,51));
  assert.equal(state.index,2);
  assert.equal(scroll(1800,62,0,{ctrlKey:true}),false);
  assert.equal(scroll(1900,62,0,{metaKey:true}),false);
  assert.equal(state.index,2);
});
test('wheel momentum stays in the deck but fresh outward gestures escape either end',()=>{
  for(const direction of [-1,1]){
    const {state,scroll}=deckWheel(2+direction);
    assert.ok(scroll(500,direction*3,0,{deltaMode:1}));
    assert.ok(scroll(530,direction*12));
    assert.ok(scroll(580,direction*2));
    assert.equal(scroll(900,direction*60),false);
    assert.equal(state.index,2+2*direction);
    assert.ok(scroll(1100,-direction,0,{deltaMode:2}));
    assert.equal(state.index,2+direction);
  }
});
test('the final message count survives a pending frame and cannot leak into another chat',()=>{
  const card={dataset:{},removeAttribute(){delete this.dataset.count}};
  const loading={dataset:{},hidden:false};
  const state={chat:{messages:{length:4179}}};
  const frames=[];
  const beat=vm.runInNewContext(block('function loadingBeat(phase)','function screen(id)')+'loadingBeat',{
    state, loaderBeat(){},document:{querySelector:()=>card},$:()=>loading,
    fmt:n=>n.toLocaleString('en-GB'),performance:{now:()=>0},reducedMotion:{matches:false},
    clamp:(n,l,h)=>Math.min(h,Math.max(l,n)),requestAnimationFrame:f=>frames.push(f)
  });
  const phase=name=>{loading.dataset.phase=name;beat(name)};
  phase('counting');
  frames.shift()(100);
  assert.notEqual(card.dataset.count,'4,179');
  phase('ready');
  frames.shift()(200);
  assert.equal(card.dataset.count,'4,179');
  phase('counting');
  state.chat={messages:{length:83}};
  phase('reading');
  frames.shift()(300);
  assert.equal(card.dataset.count,undefined);
});
test('sample prepares audio in the initiating gesture before import and offers a quiz sound toggle',()=>{
  const events=[];
  vm.runInNewContext(block('function startSample()', "for (const link of document.querySelectorAll('.sample-link')")+'startSample()',{
    $:()=>({hidden:false}),fromFile:false,track(){},sfx:{wake:()=>events.push('wake'),play:name=>events.push(name)},
    importChat:()=>events.push('import')
  });
  assert.equal(events[0],'wake');
  assert.equal(events.at(-1),'import');
  assert.ok(events.length>=3);
  assert.match(html,/<div class="quiz-top">[\s\S]*?<button class="[^"]*sound-toggle[^"]*"[^>]*aria-label="Quiz sounds"/);
});
test('export artwork has a dedicated class and cannot inherit the invite panel padding',()=>{
  const svg=html.match(/<svg class="([^"]+)"[^>]*viewBox="0 0 58 54"/);
  assert.ok(svg);
  assert.equal(svg[1],'recap-art');
  const widths=[...html.matchAll(/#pick \.recap-art\s*\{\s*width:\s*(?:clamp\()?([\d.]+)px/g)];
  assert.ok(widths.length>0);
  for(const [,width] of widths) assert.ok(Number(width)>=52);
});

function recapFinish() {
  const state={chat:{messages:[{a:'Ada'}]},year:2026,cards:[{},{}],index:2};
  const views={gallery:{hidden:true},rewind:{hidden:true},result:{hidden:false}};
  const effects=[], opened=[];
  const element=()=>({
    style:{setProperty(){}},classList:{toggle(){},add(){},remove(){}},dataset:{},children:[],
    append(){},remove(){},setAttribute(){},focus(){},querySelector:element,querySelectorAll:()=>[],
    addEventListener(){},getAnimations:()=>[],animate(){effects.push('animation')},
    showModal(){this.open=true;opened.push(this)},close(){this.open=false}
  });
  const document={
    hidden:false,body:element(),createElement:element,createElementNS:element,
    querySelector:()=>opened.find(d=>d.open)||null,addEventListener(){},removeEventListener(){}
  };
  const start=vm.runInNewContext(block('function startFinale()','\n})();')+'\nstartFinale',{
    state,document,tag:element,$:id=>views[id],finaleSlide:()=>state.cards.length,
    reducedMotion:{matches:true},deckSeen:{cards:state.cards,seen:new Set([0,1])},
    fromFile:true,fmt:String,requestedIndex:null,stripView:element(),
    sfx:{play(){}},feel:name=>effects.push(name),clearTimeout,setTimeout:()=>1
  });
  return {state,views,document,opened,effects,start};
}
test('an inactive recap or another modal defers the finale without spending its first showing',()=>{
  const {state,views,document,opened,effects,start}=recapFinish();
  state.index=1;assert.equal(start(),false);state.index=2;
  document.hidden=true;assert.equal(start(),false);document.hidden=false;
  for (const view of [views.gallery,views.rewind]) {
    view.hidden=false;assert.equal(start(),false);view.hidden=true;
  }
  const other=document.createElement('dialog');
  other.showModal();assert.equal(start(),false);other.close();
  assert.equal(opened.length,1);
  assert.equal(start(),true);
  assert.equal(opened.length,2);
  assert.deepEqual(effects,[],'reduced motion avoids animation and the long haptic');
});
test('a finale plays once per chat, year and deck size even after rebuilding cards',()=>{
  const {state,opened,start}=recapFinish();
  function showOnce(){
    const before=opened.length;
    assert.equal(start(),true);
    opened.at(-1).close();
    state.cards=state.cards.slice();
    assert.equal(start(),false);
    assert.equal(opened.length,before+1);
  }
  showOnce();
  state.year=2025;showOnce();
  state.cards.push({});state.index++;showOnce();
  const original=state.chat;
  state.chat={messages:[{a:'Bo'}]};showOnce();
  state.chat=original;assert.equal(start(),false);
});
test('both mute keys work and the current choice wins on upgrade',()=>{
  for(const [current,legacy,enabled] of [[null,null,true],[null,'off',false],['off','on',false],['on','off',true]]){
    const events=[];
    vm.runInNewContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+
      "sfx.play('charge',2);sfx.play('charge',3);sfx.play('combo',4)",{
      IN_APP:true, document:{hidden:false,documentElement:{dataset:{soundBank:'1'}}},performance:{now:()=>0},
      localStorage:{getItem:k=>k==='yapstats-sound'?legacy:current}, toApp:m=>events.push(m.name+m.level)
    });
    assert.deepEqual(events,enabled?['charge2','charge3','combo4']:[]);
  }
});
test('mute during first decode cancels pending playback',async()=>{
  let started=false;
  class Context {
    state='running';
    decodeAudioData(){return Promise.resolve({})}
    createBufferSource(){started=true}
    suspend(){return Promise.resolve()}
  }
  vm.runInNewContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+
    "sfx.play('pop');sfx.set(false)",{IN_APP:false,document:{hidden:false},performance:{now:()=>0},atob,AudioContext:Context});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(started,false);
});
