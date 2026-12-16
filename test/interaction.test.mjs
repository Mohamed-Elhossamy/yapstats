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
test('native cue dispatch covers intro, quiz, chest and mute without needing an audio gesture',()=>{
  const events=[];
  vm.runInNewContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+
    "sfx.play('typing');sfx.play('lightning');sfx.play('correct');sfx.play('burst');sfx.set(false);sfx.play('combo');",{
      IN_APP:true,document:{hidden:false,documentElement:{dataset:{soundBank:'1'}}},performance:{now:()=>18},toApp:e=>events.push(e.name||e.type)
    });
  assert.deepEqual(events,['typing','lightning','correct','burst','stopCues']);
});
test('blocked audio session and unavailable reverb still allow dry web audio',()=>{
  let played=0;
  const node=()=>({connect(next){return next},gain:{setValueAtTime(){},exponentialRampToValueAtTime(){}},frequency:{setValueAtTime(){},exponentialRampToValueAtTime(){}},start(){played++},stop(){}});
  class Context{
    sampleRate=8000;state='running';currentTime=1;
    createGain=node;createOscillator=node;
    createDynamicsCompressor(){return {...node(),ratio:{},threshold:{}}}
    createBuffer(){return {getChannelData:()=>new Float32Array(10)}}
    createConvolver(){throw Error('unsupported')}
  }
  vm.runInNewContext(block('const SOUND_KEY =',"document.addEventListener('visibilitychange'")+"sfx.wake();sfx.play('correct');",{
    IN_APP:false,AudioContext:Context,navigator:{get audioSession(){throw Error('blocked')}},document:{hidden:false},performance:{now:()=>250}
  });
  assert.ok(played>0);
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
