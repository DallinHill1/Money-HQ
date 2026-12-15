import assert from 'node:assert/strict';
import express from 'express';
import {PGlite} from '@electric-sql/pglite';
import {JSDOM} from 'jsdom';
import {readFileSync} from 'node:fs';
import {installShowdown} from './server.js';
import {normalizeEvent,weekKey,seasonYear,bowlEvent} from './logic.js';
process.env.NODE_ENV='test';
const season=seasonYear(),bowlId='bowl-'+season,start=new Date(Date.now()+3*86400000);
const fixture=(id,days=0)=>({id:String(id),date:new Date(start.getTime()+days*86400000).toISOString(),season:{year:season,type:2},
  status:{type:{state:'pre',completed:false}},competitions:[{type:{id:'1'},notes:[],competitors:[
    {homeAway:'home',team:{id:'252',displayName:'BYU'},score:'0',records:[{type:'homerecord',summary:'7-0'},{type:'total',summary:'10-2'}]},
    {homeAway:'away',team:{id:'254',displayName:'Utah'},score:'0',records:[{name:'overall',summary:'11-2'}]}],
    odds:[{spread:5.5,homeTeamOdds:{underdog:true}}]}]});
let events=[fixture(8001)];
const db=new PGlite();const pool={query:async(s,a)=>!a&&s.includes(';')?(await db.exec(s),{rows:[]}):db.query(s,a)};
const app=express(),control=installShowdown(app,pool,{background:false,fetcher:async()=>({ok:true,json:async()=>({events,season:{year:season,type:2}})})});
const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
const origin='http://127.0.0.1:'+server.address().port;
let session;
async function req(path,method='GET',body){const r=await fetch(origin+'/showdown/api/'+path,{method,
  headers:{Origin:origin,'Content-Type':'application/json',...(session?{Cookie:session.cookie,'X-CSRF-Token':session.csrfToken}:{})},
  ...(body?{body:JSON.stringify(body)}:{})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')};}
try {
  await control.refresh(true);
  const account=await req('account','POST',{action:'register',name:'Bowl Player',email:'bowl@example.test',password:'Test-password-123'});
  assert.equal(account.status,200);session={...account.data,cookie:account.cookie.split(';')[0]};
  for(const mode of ['straight','spread'])assert.equal((await req('pick','PUT',{gameId:'8001',mode,team:'home'})).status,200);
  const historicalWeek=weekKey(new Date(Date.now()-14*86400000));
  await db.query('INSERT INTO showdown.weeks(id,season,published) VALUES($1,$2,true)',[historicalWeek,season]);
  await db.query(`INSERT INTO showdown.games(id,week_id,home,away,home_id,away_id,start_at,status,home_score,away_score,featured,home_record,away_record)
    VALUES('7999',$1,'BYU','Utah','252','254',now()-INTERVAL '14 days','final',28,21,true,'10-2','11-2')`,[historicalWeek]);
  await db.query("INSERT INTO showdown.picks(member_id,game_id,mode,team) VALUES($1,'7999','straight','home')",[session.id]);
  events=Array.from({length:12},(_,i)=>fixture(8001+i,i*2));
  for(const e of events){e.season.type=3;e.competitions[0].type={id:'42'};e.competitions[0].notes=[{headline:'Bowl '+e.id}];}
  // A January CFP championship belongs to the original season even if teams are unknown.
  const cfp=fixture(8090,35);cfp.season.type=3;cfp.competitions[0].notes=[{headline:'College Football Playoff National Championship'}];
  cfp.competitions[0].competitors.forEach(c=>c.team={id:'-1',displayName:'TBD'});events.push(cfp);
  const fcs=fixture(8091,15);fcs.season.type=3;fcs.competitions[0].notes=[{headline:'FCS Playoffs Semifinal'}];events.push(fcs);
  assert.equal(bowlEvent(fcs),false);assert.equal(normalizeEvent(cfp,season).week_id,bowlId);
  events[0].competitions[0].odds[0].spread=20.5;
  await control.refresh(true);
  let boot=(await req('bootstrap')).data;
  assert.equal(boot.week,bowlId,'Bowl Season is the default slate');
  assert.equal(boot.data.games.length,13,'Every bowl and CFP game appears without an eight-game cap');
  assert.equal(boot.weeks.filter(w=>w.id===bowlId).length,1);
  assert.equal(boot.weeks[0].label,'Bowl Season');
  assert.ok(boot.weeks.every(w=>w.id===bowlId||w.id<weekKey(start)),'No separate postseason weekly slates');
  assert.ok(boot.weeks.some(w=>w.id===historicalWeek),'Earlier results remain accessible');
  assert.equal((await req('week/'+historicalWeek)).data.games[0].straight,'home');
  const migrated=boot.data.games.find(g=>g.id==='8001');
  assert.equal(migrated.straight,'home');assert.equal(migrated.spread,'home');assert.equal(migrated.home_spread,5.5);
  assert.equal(migrated.display_home_spread,20.5,'Visible spreads update without changing frozen bonus lines');
  assert.equal(migrated.home_record,'10-2');assert.equal(migrated.away_record,'11-2');
  events[0].competitions[0].competitors.forEach(c=>delete c.records);
  events[0].competitions[0].odds=[];
  await control.refresh(true);
  const preserved=(await req('bootstrap')).data.data.games.find(g=>g.id==='8001');
  assert.equal(preserved.home_record,'10-2');assert.equal(preserved.away_record,'11-2');assert.equal(preserved.display_home_spread,20.5);
  assert.equal(boot.weekly.straight[0].submitted,1,'Saved picks move to Bowl Season standings');
  assert.equal((await req('pick','PUT',{gameId:'8090',mode:'straight',team:'home'})).status,409,'TBD matchups cannot accept picks');
  events.find(e=>e.id==='8090').competitions[0].competitors.forEach((c,i)=>c.team={id:String(252+i),displayName:'Finalist '+i});
  await control.refresh(true);
  assert.equal((await req('pick','PUT',{gameId:'8090',mode:'straight',team:'home'})).status,200,'Picks open when both teams qualify');
  // Graded games keep both the selected team and the public pick reveal button.
  events[0].status.type={completed:true,state:'post'};
  events[0].date=new Date(Date.now()-86400000).toISOString();
  events[0].competitions[0].competitors[0].score='28';events[0].competitions[0].competitors[1].score='21';
  await control.refresh(true);boot=(await req('bootstrap')).data;
  assert.equal(boot.data.games.find(g=>g.id==='8001').spreadGrade.points,3);
  assert.equal((await req('reveal/8001')).data.length,2);
  const html=readFileSync(new URL('./public/index.html',import.meta.url),'utf8'),script=readFileSync(new URL('./public/app.js',import.meta.url),'utf8');
  const dom=new JSDOM(html,{url:origin+'/showdown/',runScripts:'outside-only'});
  dom.window.setInterval=()=>0;dom.window.fetch=async path=>new Response(JSON.stringify(path.includes('/reveal/')
    ? [{name:'Bowl Player',mode:'straight',team:'BYU'},{name:'Bowl Player',mode:'spread',team:'BYU'}] : boot));
  dom.window.HTMLDialogElement.prototype.showModal=function(){this.setAttribute('open','');};
  dom.window.HTMLDialogElement.prototype.close=function(){this.dispatchEvent(new dom.window.Event('close'));};
  dom.window.eval(script);
  for(let n=0;n<100&&!dom.window.document.querySelector('[data-reveal="8001"]');n++)await new Promise(r=>setTimeout(r,5));
  const doc=dom.window.document;
  assert.match(doc.querySelector('[data-pick="8001"][data-side="home"]').textContent,/Picked/);
  assert.ok(doc.querySelector('[data-reveal="8001"]'),'View picks remains after final grading');
  assert.match(doc.querySelector('[data-pick="8001"]').closest('article').textContent,/Your pick: BYU/);
  assert.equal(doc.querySelector('[data-mode="spread"]'),null);assert.doesNotMatch(doc.body.textContent,/Spread Challenge|Two ways to play|Two competitions/);
  const home=doc.querySelector('[data-pick="8001"][data-side="home"]'),away=doc.querySelector('[data-pick="8001"][data-side="away"]');
  assert.match(home.textContent,/Record: 10-2/);assert.match(away.textContent,/Record: 11-2/);
  assert.match(home.textContent,/Spread: \+20.5/);assert.match(away.textContent,/Spread: -20.5/);
  doc.querySelector('[data-reveal="8001"]').click();
  for(let n=0;n<100&&!doc.querySelector('#modal');n++)await new Promise(r=>setTimeout(r,5));
  assert.equal(doc.querySelectorAll('#modal .rule').length,1,'Paused Spread Challenge is hidden from pick reveals');
  assert.doesNotMatch(doc.querySelector('#modal').textContent,/Spread Challenge/);doc.querySelector('.modal-close').click();
  assert.equal(doc.querySelector('#week').selectedOptions[0].textContent,'Bowl Season');
  doc.querySelector('#standings').click();doc.querySelector('[data-scope="week"]').click();assert.match(doc.body.textContent,/Bowl Season standings/);
  boot.me=null;boot.data.games.forEach(g=>{g.straight=null;g.spread=null;g.straightGrade=null;g.spreadGrade=null;});
  await dom.window.refresh();assert.match(doc.body.textContent,/Sign in to see your saved picks and results/);assert.match(doc.body.textContent,/—\/13 PICKS/);
  dom.window.close();
  console.log('PASS bowl season: all games and CFP rounds in one slate across calendar years; migrated picks, immutable lines, historical results, postseason standings, TBD locks, final pick visibility and signed-out guidance.');
}finally{control.stop();server.close();await db.close();}
