import assert from 'node:assert/strict';
import express from 'express';
import { JSDOM } from 'jsdom';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { installShowdown } from './server.js';
import { grade, normalizeEvent, selectSlate, weekKey, standings } from './logic.js';
process.env.NODE_ENV='test';
for(const [spread,team,home,away,result,points] of [
 [-5.5,'home',24,20,'win',1], // Favorite wins without covering.
 [-5,'home',25,20,'win',1], // Winning margin equals spread: still a win.
 [-20,'home',21,20,'win',1],
 [5,'away',20,24,'win',1], // Away favorite wins without covering.
 [-5,'away',24,20,'loss',0], // Losing underdog covers, but earns no points.
 [-5.5,'away',24,20,'loss',0],
 [5.5,'home',20,24,'loss',0],
 [-5,'away',20,24,'win',2],[-5.5,'away',20,24,'win',3],
 [5,'home',24,20,'win',2],[5.5,'home',24,20,'win',3],
 [0,'away',20,24,'win',1],[null,'home',24,20,'win',1],
 [5.5,'home',21,21,'push',0],[-5.5,'away',30,20,'loss',0]
])assert.deepEqual(grade({status:'final',home_score:home,away_score:away,home_spread:spread},'spread',team),{result,points});
const historical=standings([
 {member_id:1,name:'Player',mode:'spread',team:'home',status:'final',home_score:24,away_score:20,home_spread:-5.5},
 {member_id:1,name:'Player',mode:'spread',team:'away',status:'final',home_score:24,away_score:20,home_spread:-5.5},
 {member_id:1,name:'Player',mode:'spread',team:'home',status:'final',home_score:24,away_score:20,home_spread:5.5}
]);assert.equal(historical.spread[0].points,4);assert.equal(historical.spread[0].wins,2);assert.equal(historical.spread[0].losses,1);
assert.equal(grade({status:'live',home_score:40,away_score:0},'straight','home').result,'pending');
assert.equal(grade({status:'final',home_score:21,away_score:21},'straight','home').result,'push');
assert.equal(grade({status:'canceled'},'straight','home').result,'void');
assert.equal(weekKey(new Date('2026-11-16T02:00Z')),'2026-11-09');assert.equal(weekKey(new Date('2026-11-16T15:00Z')),'2026-11-16');
const start=new Date(Date.now()+3*86400000).toISOString();
function event(id,homeId='1',awayId='2',rank=99){return {id:String(id),date:start,season:{year:new Date().getFullYear()},status:{type:{state:'pre',completed:false}},competitions:[{competitors:[{homeAway:'home',team:{id:homeId,displayName:'Home '+homeId},curatedRank:{current:rank},score:'0'},{homeAway:'away',team:{id:awayId,displayName:'Away '+awayId},curatedRank:{current:rank},score:'0'}],odds:[{provider:{name:'DraftKings'},spread:5.5,homeTeamOdds:{favorite:false,underdog:true},pointSpread:{home:{close:{line:'+5.5'}}}}]}]};}
let events=Array.from({length:12},(_,i)=>event(100+i,String(i+1),String(i+30),i+1));events.push(event(200,'252','999'),event(201,'254','300'),event(202,'2483','301'));
const games=events.map(e=>normalizeEvent(e,new Date().getFullYear()));assert.equal(selectSlate(games).length,8);assert.ok(selectSlate(games).some(g=>g.home_id==='252'));assert.ok(selectSlate(games).some(g=>g.home_id==='254'));assert.ok(selectSlate(games).some(g=>g.home_id==='2483'));
const mandatoryOverflow=Array.from({length:9},(_,i)=>normalizeEvent(event(300+i,'2483',String(500+i)),new Date().getFullYear()));assert.equal(selectSlate(mandatoryOverflow).length,9);
const signed=event(999);signed.competitions[0].odds[0].spread=7.5;signed.competitions[0].odds[0].pointSpread=undefined;signed.competitions[0].odds[0].homeTeamOdds={favorite:true};assert.equal(normalizeEvent(signed,2026).home_spread,-7.5);
const absent=event(998);absent.competitions[0].odds=[];assert.equal(normalizeEvent(absent,2026).home_spread,null);
const db=new PGlite();const pool={query:async(sql,args)=>{if(!args&&sql.includes(';')){await db.exec(sql);return {rows:[],rowCount:0};}const r=await db.query(sql,args);return {...r,rowCount:r.affectedRows||r.rows.length};}};
let upstreamFails=false,providerGate=null;
const fetcher=async url=>{if(providerGate)await providerGate;if(upstreamFails)throw Error('Test provider outage');return {ok:true,json:async()=>({events,season:{year:new Date().getFullYear()}})};};
const app=express();const control=installShowdown(app,pool,{fetcher});const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const origin='http://127.0.0.1:'+server.address().port;
async function req(path,{method='GET',body,session,headers={}}={}){const r=await fetch(origin+'/showdown'+path,{method,headers:{Origin:origin,'Content-Type':'application/json',...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken}:{}),...headers},...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json().catch(()=>null),cookie:r.headers.get('set-cookie')};}
async function account(email,action='register'){const r=await req('/api/account',{method:'POST',body:{name:'Player '+email,email,password:'Test-password-123',action}});assert.equal(r.status,200,JSON.stringify(r.data));return {...r.data,cookie:r.cookie.split(';')[0]};}
try{
 await control.ready();await control.refresh(true);const meta=await req('/api/weeks');assert.equal(meta.status,200);const week=meta.data.weeks[0].id;assert.equal(meta.data.weeks[0].published,true);
 let slate=(await req('/api/week/'+week)).data;assert.equal(slate.games.length,8);const id=slate.games[0].id;assert.equal((await req('/api/status')).data.apiKeyRequired,false);
 assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:id,mode:'straight',team:'home'}})).status,401);
 const alice=await account('alice@example.test'),bob=await account('bob@example.test');assert.match(alice.cookie,/showdown_session=/);
 assert.equal((await req('/api/me',{session:alice})).data.name,'Player alice@example.test');
 for(const headers of [{Origin:'https://attacker.example'},{'X-CSRF-Token':'wrong'}])assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:id,mode:'straight',team:'home'},session:alice,headers})).status,403);
 for(const [mode,team] of [['straight','home'],['spread','away']])assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:id,mode,team},session:alice})).status,200);
 assert.equal((await req('/api/week/'+week,{session:alice})).data.games.find(g=>g.id===id).straight,'home');assert.equal((await req('/api/week/'+week,{session:bob})).data.games.find(g=>g.id===id).straight,null);assert.equal((await req('/api/reveal/'+id)).status,403);
 // A stalled provider must not hold cached games, confirmed identity or existing picks hostage.
 let releaseProvider;providerGate=new Promise(resolve=>{releaseProvider=resolve;});
 const syncing=control.refresh(true);
 const boot=await Promise.race([req('/api/bootstrap?week='+week,{session:alice}),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Bootstrap waited for football provider')),1500);timer.unref();})]);
 assert.equal(boot.data.me.id,alice.id);assert.equal(boot.data.data.games.find(g=>g.id===id).straight,'home');assert.equal(boot.data.weeks.length,1);
 assert.equal((await req('/api/week/'+week,{session:alice})).status,200);
 releaseProvider();providerGate=null;await syncing;
 const noLine=slate.games[1].id;
 await db.query('UPDATE showdown.games SET home_spread=NULL WHERE id=$1',[noLine]);
 assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:noLine,mode:'spread',team:'home'},session:bob})).status,200);
 await db.query('UPDATE showdown.games SET home_spread=5.5 WHERE id=$1',[noLine]);
 const oldLine=(await db.query('SELECT home_spread FROM showdown.games WHERE id=$1',[id])).rows[0].home_spread;events.forEach(e=>e.competitions[0].odds[0].pointSpread.home.close.line='-20.5');await control.refresh(true);
 assert.equal((await db.query('SELECT home_spread FROM showdown.games WHERE id=$1',[id])).rows[0].home_spread,oldLine);assert.equal((await req('/api/week/'+week)).data.games.length,8);
 await db.query("UPDATE showdown.games SET start_at=now()-INTERVAL '1 minute',status='live',home_score=14,away_score=10 WHERE id=$1",[id]);assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:id,mode:'straight',team:'away'},session:alice})).status,409);
 slate=(await req('/api/week/'+week,{session:alice})).data;assert.equal(slate.games.find(g=>g.id===id).locked,true);assert.equal(slate.games.find(g=>g.id===id).home_score,14);assert.equal((await req('/api/reveal/'+id)).data.length,2);
 await db.query("UPDATE showdown.games SET status='final',home_score=24,away_score=20 WHERE id=$1",[id]);const board=(await req('/api/leaderboard')).data;assert.equal(board.straight[0].wins,1);assert.equal(board.spread.find(p=>p.id===alice.id).points,0);assert.equal(board.spread.find(p=>p.id===alice.id).losses,1);
 await db.query('UPDATE showdown.games SET home_spread=-5.5 WHERE id=$1',[id]);
 assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:id,mode:'spread',team:'home'},session:bob})).status,409);
 await db.query("INSERT INTO showdown.picks(member_id,game_id,mode,team) VALUES($1,$2,'spread','home')",[bob.id,id]);
 const corrected=(await req('/api/leaderboard?week='+week)).data.spread;assert.equal(corrected.find(p=>p.id===bob.id).points,1);assert.equal(corrected.find(p=>p.id===bob.id).wins,1);
 assert.equal((await req('/api/leaderboard')).data.spread.find(p=>p.id===bob.id).points,1);

 assert.equal((await req('/api/leaderboard?week='+week)).data.straight[0].wins,1);assert.deepEqual((await req('/api/leaderboard?week=1900-01-01')).data,{straight:[],spread:[]});
 await req('/api/logout',{method:'POST',body:{},session:alice});assert.equal((await req('/api/me',{session:alice})).data,null);const again=await account('alice@example.test','login');assert.equal((await req('/api/week/'+week,{session:again})).data.games.find(g=>g.id===id).straight,'home');
 upstreamFails=true;await control.refresh(true);assert.equal((await req('/api/status')).data.ok,true);assert.equal((await req('/api/week/'+week)).data.games.length,8);
 for(const path of ['/server.js','/logic.js','/.env'])assert.equal((await req(path)).status,404);assert.equal((await fetch(origin+'/showdown/')).status,200);
 for(let i=0;i<13;i++)await req('/api/account',{method:'POST',body:{email:'rate@example.test',password:'Test-password-123',action:'login'}});assert.equal((await req('/api/account',{method:'POST',body:{email:'rate@example.test',password:'Test-password-123',action:'login'}})).status,429);
 const dom=new JSDOM(readFileSync(new URL('./public/index.html',import.meta.url),'utf8'),{url:origin+'/showdown/',runScripts:'outside-only'});
 let browserRequests=0;const intervals=[];dom.window.fetch=(path,options)=>{browserRequests++;return fetch(new URL(path,origin),options);};dom.window.setInterval=(fn,ms)=>{intervals.push({fn,ms});return intervals.length;};
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
 dom.window.HTMLDialogElement.prototype.close=function(){this.dispatchEvent(new dom.window.Event('close'));};
 dom.window.eval(readFileSync(new URL('./public/app.js',import.meta.url),'utf8'));
 for(let n=0;n<100&&!dom.window.document.querySelector('[data-mode]');n++)await new Promise(r=>setTimeout(r,10));
 for(let n=0;n<100&&dom.window.document.querySelectorAll('.fixture').length!==8;n++)await new Promise(r=>setTimeout(r,10));
 assert.equal(dom.window.document.querySelectorAll('.fixture').length,8);assert.equal(browserRequests,1,'One request restores session, picks and boards');
 assert.equal(dom.window.document.querySelector('[data-mode=spread]'),null);assert.doesNotMatch(dom.window.document.body.textContent,/Spread Challenge|ATS|if only covers/);assert.match(dom.window.document.body.textContent,/Spread:/);
 dom.window.document.querySelector('#standings').click();dom.window.document.querySelector('[data-scope=week]').click();assert.match(dom.window.document.body.textContent,/Weekly standings/);
 dom.window.document.querySelector('#join').click();
 const doc=dom.window.document,nameInput=doc.querySelector('[name=name]'),emailInput=doc.querySelector('[name=email]'),passwordInput=doc.querySelector('[name=password]');
 assert.equal(passwordInput.minLength,10);nameInput.value='Typing Test';emailInput.value='typing@example.test';passwordInput.value='Never-submit-123';nameInput.focus();nameInput.setSelectionRange(4,4);
 const originalRoot=doc.querySelector('#app').firstElementChild;
 await dom.window.refresh();assert.equal(doc.querySelector('#app').firstElementChild,originalRoot);assert.equal(doc.querySelector('[name=name]'),nameInput);assert.equal(nameInput.selectionStart,4);assert.equal(doc.activeElement,nameInput);
 Object.defineProperty(doc,'hidden',{value:false,configurable:true});const before=browserRequests;
 doc.dispatchEvent(new dom.window.Event('visibilitychange'));intervals.find(i=>i.ms===15000).fn();assert.equal(browserRequests,before);
 doc.querySelector('#switch').click();assert.equal(doc.querySelector('[name=email]'),emailInput);assert.equal(emailInput.value,'typing@example.test');assert.equal(nameInput.disabled,true);
 doc.querySelector('#switch').click();assert.equal(doc.querySelector('[name=name]'),nameInput);assert.equal(nameInput.value,'Typing Test');assert.equal(passwordInput.value,'Never-submit-123');assert.equal(nameInput.disabled,false);
 let sent;const originalFetch=dom.window.fetch;dom.window.fetch=async(path,options)=>{if(path.endsWith('/account')){sent=JSON.parse(options.body);return new Response(JSON.stringify({error:'Test sign-up error'}),{status:409});}return originalFetch(path,options);};
 doc.querySelector('#account').dispatchEvent(new dom.window.Event('submit',{bubbles:true,cancelable:true}));
 for(let n=0;n<100&&!doc.querySelector('#formerror').textContent;n++)await new Promise(r=>setTimeout(r,1));
 assert.equal(sent.action,'register');assert.equal(sent.name,'Typing Test');assert.equal(doc.querySelector('[name=email]'),emailInput);assert.equal(passwordInput.value,'Never-submit-123');assert.equal(doc.querySelector('[type=submit]').disabled,false);
 doc.querySelector('.modal-close').click();assert.equal(doc.querySelector('#modal'),null);assert.equal(doc.body.classList.contains('modal-open'),false);dom.window.close();
 // Simulate slow saves without changing real user data. Each tap paints immediately;
 // requests for the same pick stay ordered and a failed write rolls back.
 const ui=new JSDOM(readFileSync(new URL('./public/index.html',import.meta.url),'utf8'),{url:origin+'/showdown/',runScripts:'outside-only'});
 const initial=(await req('/api/bootstrap?week='+week,{session:again})).data;
 initial.data.games.forEach(g=>{g.locked=false;g.status='scheduled';g.start_at=start;});
 let bootstrapRelease;const bootGate=new Promise(resolve=>bootstrapRelease=resolve),writes=[];
 ui.window.setInterval=()=>0;ui.window.fetch=async(path,options)=>{
  if(path.includes('/bootstrap')){await bootGate;return new Response(JSON.stringify(initial));}
  if(path.endsWith('/pick'))return new Promise(resolve=>writes.push({body:JSON.parse(options.body),resolve}));
 };
 ui.window.eval(readFileSync(new URL('./public/app.js',import.meta.url),'utf8'));
 assert.match(ui.window.document.body.textContent,/Restoring your session/);assert.equal(ui.window.document.querySelector('#join'),null);
 bootstrapRelease();for(let n=0;n<100&&!ui.window.document.querySelector('[data-pick]');n++)await new Promise(r=>setTimeout(r,1));
 const pickId=initial.data.games[1].id;
 const pick=side=>ui.window.document.querySelector(`[data-pick="${pickId}"][data-side="${side}"]`);
 pick('home').click();assert.equal(pick('home').getAttribute('aria-pressed'),'true');assert.match(pick('home').closest('article').textContent,/Saving pick/);
 assert.equal(ui.window.document.querySelector(`[data-pick="${initial.data.games[2].id}"]`).disabled,false);
 pick('away').click();assert.equal(writes.length,1);assert.equal(pick('away').getAttribute('aria-pressed'),'true');
 writes[0].resolve(new Response('{"ok":true}'));await new Promise(r=>setTimeout(r,1));assert.equal(writes.length,2);assert.equal(writes[1].body.team,'away');
 writes[1].resolve(new Response('{"ok":true}'));await new Promise(r=>setTimeout(r,1));assert.match(pick('away').closest('article').textContent,/Pick saved/);
 pick('home').click();writes[2].resolve(new Response('{"error":"Try again"}',{status:503}));await new Promise(r=>setTimeout(r,1));assert.equal(pick('away').getAttribute('aria-pressed'),'true');assert.match(ui.window.document.body.textContent,/Try again/);
 ui.window.fetch=async()=>{throw Error('Connection interrupted');};await ui.window.refresh();assert.equal(ui.window.document.querySelector('#identity').textContent,again.name);assert.equal(ui.window.document.querySelector('#join'),null);
 ui.window.close();
 // A previously published championship slate must resolve placeholders and
 // add omitted title games without losing picks or changing frozen lines.
 upstreamFails=false;
 const championshipStart=new Date(Date.now()+10*86400000).toISOString();
 const championshipWeek=weekKey(new Date(championshipStart));
 events=Array.from({length:10},(_,i)=>{
  const e=event(700+i,'-1','-2');e.date=championshipStart;
  e.competitions[0].competitors.forEach(t=>t.team.displayName='TBD');return e;
 });
 await control.refresh(true);
 let titles=(await req('/api/week/'+championshipWeek)).data.games;
 assert.equal(titles.length,8);
 const savedTitle=titles[0].id;
 assert.equal((await req('/api/pick',{method:'PUT',body:{gameId:savedTitle,mode:'straight',team:'away'},session:bob})).status,200);
 const frozenTitleLine=titles[0].home_spread;
 events.forEach((e,i)=>{
  e.competitions[0].notes=[{headline:'Conference '+i+' Championship'}];
  e.competitions[0].competitors.forEach(t=>{
   t.team.id=String((t.homeAway==='home'?1000:2000)+i);
   t.team.displayName=t.homeAway+' finalist '+i;
  });
  e.competitions[0].odds[0].pointSpread.home.close.line='-20.5';
 });
 await control.refresh(true);
 titles=(await req('/api/week/'+championshipWeek,{session:bob})).data.games;
 assert.equal(titles.length,10);
 assert.ok(titles.every(g=>g.home!=='TBD'&&g.away!=='TBD'&&Number(g.home_id)>0&&Number(g.away_id)>0));
 assert.equal(titles.find(g=>g.id===savedTitle).straight,'away');
 assert.equal(titles.find(g=>g.id===savedTitle).home_spread,frozenTitleLine);
 events.forEach(e=>e.competitions[0].competitors.forEach(t=>{t.team.id='-1';t.team.displayName='TBD';}));
 await control.refresh(true);
 titles=(await req('/api/week/'+championshipWeek,{session:bob})).data.games;
 assert.ok(titles.every(g=>g.home!=='TBD'&&g.away!=='TBD'));
 assert.equal(titles.find(g=>g.id===savedTitle).straight,'away');
 console.log('PASS championship refresh: all ten games, resolved names and IDs, no placeholder regression, retained picks and frozen lines.');
 console.log('PASS speed: cached reads survive stalled provider, single-request startup restores session, optimistic taps remain enabled, rapid changes save in order, failed writes roll back and connection errors preserve identity.');
 console.log('PASS signup form: late refresh preserves inputs/focus/caret, background refresh pauses, mode switches preserve drafts, failed signup keeps typed values.');
 console.log('PASS Showdown: scoring thresholds, BYU/Utah/Oregon inclusion, automatic slate, mandatory overflow, Mountain weeks, signed/missing/frozen lines, public preview, two-user isolation, CSRF, kickoff locks, live/final scores, weekly/season boards, persistent picks, outage fallback, source protection and rate limits.');
}finally{server.close();await db.close();}
