import assert from 'node:assert/strict';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';
import { installShowdown } from './server.js';

process.env.NODE_ENV = 'test';
const db = new PGlite();
const pool = {query: async (sql,args) => !args && sql.includes(';')
  ? (await db.exec(sql), {rows:[]}) : db.query(sql,args)};
let now = new Date('2026-12-14T16:00:00Z');
let scenario = 'fallback';
const calls = [];
const finalEvent = id => ({id, date:'2026-11-07T20:00:00Z', season:{year:2026},
  status:{type:{completed:true,state:'post',name:'STATUS_FINAL'}},
  competitions:[{date:'2026-11-07T20:00:00Z', status:{type:{completed:true,state:'post',name:'STATUS_FINAL'}},
    competitors:[{homeAway:'home',team:{id:'252',displayName:'BYU'},score:'28',record:[{type:'total',summary:'10-2'}]},
      {homeAway:'away',team:{id:'254',displayName:'Utah'},score:'21',record:[{type:'total',summary:'11-2'}]}]}]});
const fetcher = async url => {
  calls.push(url);
  const u = new URL(url), summary = u.pathname.endsWith('/summary'), historical = u.searchParams.has('dates');
  if (u.host === 'site.api.espn.com') return {ok:false,status:403};
  if (scenario === 'cdn' && u.host !== 'cdn.espn.com') return {ok:true,json:async()=>({})};
  if (scenario === 'current-outage' && !summary && !historical) throw Error('Current scoreboard unavailable');
  if (scenario === 'summary-outage' && summary) throw Error('Summary unavailable');
  if (summary) return {ok:true,json:async()=>({header:{...finalEvent(u.searchParams.get('event')), date:undefined}})};
  const events = historical ? (scenario === 'summary-outage' ? [] : scenario === 'cdn'
    ? [finalEvent('901'),finalEvent('902'),finalEvent('903')] : [finalEvent('901'),finalEvent('903')])
    : scenario === 'stale' ? [{...finalEvent('901'),status:{type:{state:'pre',completed:false}}}]
    : scenario === 'incomplete-final' ? [{...finalEvent('901'),competitions:[{...finalEvent('901').competitions[0],
      competitors:finalEvent('901').competitions[0].competitors.map(c=>({...c,score:null}))}]}] : [];
  const data = {events,season:{year:2026}};
  return {ok:true,json:async()=>u.host === 'cdn.espn.com' ? {content:{sbData:data}} : data};
};
const app = express();
const control = installShowdown(app,pool,{fetcher,clock:()=>now,background:false});
const server = app.listen(0,'127.0.0.1');
await new Promise(resolve=>server.once('listening',resolve));
const read = async path => (await fetch(`http://127.0.0.1:${server.address().port}/showdown/api/${path}`)).json();
try {
  await control.ready();
  await db.query("INSERT INTO showdown.weeks(id,season,published) VALUES('2026-11-02',2026,true)");
  await db.query("INSERT INTO showdown.members(id,name,email,password_salt,password_hash) VALUES(1,'Player','player@example.test','salt','hash')");
  for (const id of ['901','902','903']) {
    await db.query(`INSERT INTO showdown.games(id,week_id,home,away,home_id,away_id,start_at,status,home_spread,featured)
      VALUES($1,'2026-11-02','BYU','Utah','252','254','2026-11-07T20:00:00Z',$2,5.5,true)`,[id,id==='903'?'final':'scheduled']);
    await db.query("INSERT INTO showdown.picks(member_id,game_id,mode,team) VALUES(1,$1,'spread','home')",[id]);
  }
  await control.refresh(true);
  assert.ok(calls.some(url=>url.includes('site.web.api.espn.com')),'403 falls back to the web feed');
  assert.ok(calls.some(url=>url.includes('dates=20261102-20261109')),'Recover slates older than thirty days by date');
  assert.ok(calls.some(url=>url.includes('summary?event=902')),'Missing scoreboard events fall back to individual summaries');
  let games = (await read('week/2026-11-02')).games;
  assert.ok(games.every(g=>g.status==='final'&&g.home_score===28&&g.away_score===21));
  assert.ok(games.every(g=>g.home_spread===5.5),'Recovery preserves frozen bonus lines');
  assert.equal((await read('leaderboard')).spread[0].points,9,'Finals immediately update the standings');
  await control.refresh(true);
  assert.equal((await read('leaderboard')).spread[0].points,9,'Retrying never doubles points');
  await db.query("UPDATE showdown.games SET home_record=NULL,away_record=NULL,record_synced_at=NULL WHERE id='901'");
  await control.refresh(true);
  const backfilled=(await db.query("SELECT home_record,away_record FROM showdown.games WHERE id='901'")).rows[0];
  assert.equal(backfilled.home_record,'10-2');assert.equal(backfilled.away_record,'11-2','Already-final games get their missing records backfilled');

  for (scenario of ['stale','incomplete-final']) {
    await control.refresh(true);
    const saved = (await db.query("SELECT * FROM showdown.games WHERE id='901'")).rows[0];
    assert.equal(saved.status,'final'); assert.equal(saved.home_score,28);
  }
  scenario = 'current-outage';
  await db.query("UPDATE showdown.games SET status='live',home_score=14 WHERE id='902'");
  await control.refresh(true);
  assert.equal((await db.query("SELECT status,home_score FROM showdown.games WHERE id='902'")).rows[0].home_score,28,
    'Current scoreboard outage does not block summary recovery');
  assert.match((await read('status')).error,/Current scoreboard unavailable/);

  scenario = 'summary-outage';
  await db.query("UPDATE showdown.games SET status='live' WHERE id='902'");
  await control.refresh(true);
  assert.match((await read('status')).error,/Game 902/,'An unfinished game failure stays visible instead of claiming a successful sync');

  scenario = 'cdn';
  await control.refresh(true);
  assert.ok(calls.some(url=>url.includes('cdn.espn.com')),'Malformed feeds fall back to the CDN scoreboard');
  assert.equal((await read('status')).error,null);
  const count = calls.length;
  now = new Date(now.getTime()+14999); await control.refresh();
  assert.equal(calls.length,count);
  now = new Date(now.getTime()+1); await control.refresh();
  assert.ok(calls.length>count,'Scores refresh after fifteen seconds');
  console.log('PASS score sync: provider failover, historical and summary recovery during outages, incomplete finals, frozen picks/lines, immediate idempotent points, final regression protection, error reporting, CDN payload and fifteen-second cadence.');
} finally { control.stop(); server.close(); await db.close(); }
