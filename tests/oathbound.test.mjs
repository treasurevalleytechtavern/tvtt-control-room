import {project,videoId} from '../oathbound.mjs'
// Run against disposable PostgreSQL only. Set PGLITE to a local module path if needed.
import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const {PGlite}=await import(process.env.PGLITE || '@electric-sql/pglite')
assert.equal(videoId('https://youtu.be/abcdefghijk?t=4'),'abcdefghijk')
assert.throws(()=>videoId('https://example.org/watch?v=abcdefghijk'))
const sample={code:'010',title:'Hidden',teaser:'Early',tracks:[{title:'One',lyrics:'Secret',youtube:'abcdefghijk',video_at:'2029-01-01'}]}
assert.deepEqual(project(sample,'teaser',0),{code:'010',message:'Early',phase:'teaser'})
assert.equal(project(sample,'announced',0).tracks.length,0)
assert.equal(project(sample,'announced',Date.parse('2030-01-01')).tracks[0].lyrics,undefined)
assert.equal(project(sample,'released',0).tracks[0].youtube,null)
const db=new PGlite()
const id='00000000-0000-0000-0000-000000000001'
const run=file=>db.exec(readFileSync(file,'utf8'))
await db.exec(`create role anon; create role authenticated; create schema tvtt_private;
create table public.organizations(id uuid,slug text,status text);
insert into public.organizations values ('${id}','oathbound','active');
create function tvtt_private.is_platform_admin() returns boolean language sql as $$
 select current_setting('test.admin',true)='yes' $$;`)
await run(process.env.MUSIC_SCHEMA||'../Oathbound-Music/music.sql')
const sql='supabase/migrations/20261222000100_oathbound_publishing.sql'
await run(sql)
const call=async(op='read',draft=null,prev=null,org=id)=>(await db.query(
 'select public.oathbound_editor_v1($1,$2,$3,$4) as data',[org,op,draft,prev])).rows[0].data
await db.exec('set role anon')
await assert.rejects(call())
await assert.rejects(db.query('select * from oathbound_music.site_preferences'))
await db.exec('set role authenticated')
await assert.rejects(call())
await db.exec("set test.admin='yes'")
await assert.rejects(call('read',null,null,id.replace(/1$/,'2')))
const r={code:'005',enabled:true,kind:'EP',teaser:'Early',title:'Secret',slug:'secret',links:{},
 tracks:[{title:'One',lyrics:'Private'},{title:'Two'}]}
const saved=(await call('release',r)).releases[0]
assert.equal(saved.tracks.length,2)
await assert.rejects(call('release',r))
await assert.rejects(call('release',{...r,tracks:[{title:''}]},saved))
assert.deepEqual((await call()).releases[0],saved)
const edited=(await call('release',{...r,tracks:r.tracks.toReversed()},saved)).releases[0]
assert.equal(edited.tracks[0].title,'Two')
await assert.rejects(call('release',r,saved))
const link={label:'Home',url:'https://oathboundband.com/'}
const menu={header:[link],footer:[link]}
const sites={music:menu,tour:menu,credit:'Example'}
await assert.rejects(call('sites',{...sites,creditUrl:'javascript:bad'},{}))
assert.deepEqual((await call('sites',sites,{})).sites,sites)
await assert.rejects(call('sites',sites,{}))
await db.exec('reset role')
await run(sql)
await db.exec('set role anon')
const result=(await db.query("select public.oathbound_sites_v1() as sites, public.oathbound_music_v1('005') as page")).rows[0]
assert.deepEqual(result.sites,sites)
assert.deepEqual(result.page,[{phase:'teaser',code:'005',message:'Early'}])
await db.close()
console.log('Oathbound editor permissions, persistence, conflicts, rollback and public projections passed')
