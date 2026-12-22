import {readFileSync} from 'node:fs'
import assert from 'node:assert/strict'
const {PGlite}=await import(process.env.PGLITE||'@electric-sql/pglite')
const db=new PGlite()
const file=path=>db.exec(readFileSync(path,'utf8'))
const uid=n=>'00000000-0000-0000-0000-'+String(n).padStart(12,'0')
const select=async(sql,params=[])=> (await db.query('select '+sql+' as d',params)).rows[0].d
const editor=(org=1,operation='read',draft=null,previous=null)=>select('public.artist_editor_v1($1,$2,$3,$4)',[uid(org),operation,draft,previous])
const feed=(host,route='')=>select('public.artist_music_v1($1,$2)',[host,route])
const ob='music.oathboundband.com'
const migration='supabase/migrations/20261222000200_artist_publishing.sql'
try{
await db.exec(`create role anon;create role authenticated;create schema tvtt_private;create schema auth;
create schema storage;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(bucket_id text,name text);

create function auth.uid() returns uuid language sql as $$ select current_setting('test.uid',true)::uuid $$;
create function tvtt_private.is_platform_admin() returns boolean language sql as $$ select current_setting('test.admin',true)='yes' $$;
create table public.organizations(id uuid primary key,slug text,status text);
create table public.organization_memberships(organization_id uuid,user_id uuid,status text,role text);
create table public.artists(id uuid primary key,organization_id uuid,name text);
create table public.websites(id uuid primary key default gen_random_uuid(),organization_id uuid,name text,slug text unique,
canonical_domain text,website_url text,website_type text,publishing_scope text,status text,auto_match_events boolean);
create table public.website_artists(website_id uuid,artist_id uuid,primary key(website_id,artist_id));
insert into public.organizations values ('${uid(1)}','oathbound','active'),('${uid(2)}','label','active');
insert into public.artists values ('${uid(11)}','${uid(1)}','Oathbound'),('${uid(21)}','${uid(2)}','A'),('${uid(22)}','${uid(2)}','B');
insert into public.websites(id,organization_id,name,status) values
 ('${uid(31)}','${uid(2)}','A Music','active'),('${uid(32)}','${uid(2)}','B Music','active');
insert into public.organization_memberships values ('${uid(2)}','${uid(51)}','active','editor'),('${uid(2)}','${uid(52)}','active','owner');
set test.admin='yes';`)
const path=process.env.MUSIC_ROOT||'../Oathbound-Music'
await file(path+'/music.sql')
await file(path+'/catalog.sql')
await file('supabase/migrations/20261222000100_oathbound_publishing.sql')
await db.exec("insert into oathbound_music.releases(code,teaser,title,enabled) values('003','Secret link','Private title',true)")
await file(migration)
const guard='supabase/migrations/20261222000300_music_artist_eligibility.sql'
await file(guard)
await file(guard)
// A lineup artist shares the client's directory and even its tour site, but not its music site.
await db.exec(`insert into public.artists values ('${uid(12)}','${uid(1)}','Support act');
insert into public.websites(id,organization_id,name,status) values ('${uid(33)}','${uid(1)}','Tour','active');
insert into public.website_artists values ('${uid(33)}','${uid(12)}')`)
await db.exec('set role authenticated')
const supportDraft={artist_id:uid(12),code:'001',title:'Tour guest',kind:'EP',enabled:false,
  featured:[],tracks:[],links:{},destinations:[]}
await assert.rejects(editor(1,'release',supportDraft),/Link the primary artist/)
const first=await editor()
assert.equal(first.releases.length,3)
assert.equal((await feed(ob,'until-its-gone'))[0].tracks.length,5)
assert.equal((await feed(ob,'002'))[0].tracks.length,9)
assert.deepEqual(await feed(ob,'003'),[{phase:'teaser',message:'Secret link',code:'003'}])
const links=[{label:'Home',url:'https://example.org'}]
const settings={music:{header:links,footer:links},credit:'Studio'}
for(const [site,artist,host] of [[31,21,'music.a.example'],[32,22,'music.b.example'],[32,21,'music.b.example']]){
 const old=(await editor(2)).websites.find(w=>w.id===uid(site))
 await editor(2,'website',{host,settings,website_id:uid(site),link_artist:uid(artist)},old)
}
const dest=n=>({website_id:uid(n),status:'approved',inherit:true})
const r={artist_id:uid(21),code:'001',title:'Album A',kind:'EP',slug:'debut',tracks:[{title:'Song A',lyrics:'Lyrics A'}],
 links:{},enabled:true,release_at:'2024-01-01T00:00:00Z',featured:['Guest'],destinations:[dest(31)]}
const a=(await editor(2,'release',r)).releases[0]
const b={...r,artist_id:uid(22),title:'Album B',destinations:[dest(32)]}
await editor(2,'release',b)
assert.equal((await feed('music.a.example','001'))[0].title,'Album A')
assert.equal((await feed('music.b.example','debut'))[0].title,'Album B')
assert.equal((await feed(ob,'001'))[0].title,'Until It’s Gone')
await assert.rejects(editor(2,'release',{...a,destinations:[dest(32)]},a),/already uses/)
await assert.rejects(editor(2,'release',{...b,code:'002',slug:'second',destinations:[dest(31)]}),/not linked/)
await assert.rejects(editor(1,'release',r),/primary artist/)
const shared={...r,code:'002',slug:'second',announcement:'Coming',destinations:[dest(31),{...dest(32),inherit:false,announce_at:'2020-01-01',release_at:'2099-01-01'}]}
await editor(2,'release',shared)
assert.equal((await feed('music.b.example','002'))[0].phase,'announced')
assert.deepEqual(await feed('music.b.example','second'),[])
assert.equal((await feed('music.a.example','second'))[0].phase,'released')
await editor(2,'release',{...a,enabled:false},a)
await assert.rejects(editor(2,'release',a,a),/changed/)
assert.deepEqual(await feed('music.a.example','001'),[])
await db.exec(`set test.admin='no';set test.uid='${uid(51)}'`)
await assert.rejects(editor(1),/denied/)
await assert.rejects(editor(2,'release',{...r,code:'003',slug:'third'}),/publisher/)
const pending={...r,code:'003',slug:'third',destinations:[{...dest(31),status:'pending'}]}
await editor(2,'release',pending)
assert.deepEqual(await feed('music.a.example','003'),[])
await db.exec(`set test.uid='${uid(52)}'`)
const p=(await editor(2)).releases.find(rec=>rec.code==='003')
await editor(2,'release',{...p,destinations:[dest(31)]},p)
assert.equal((await feed('music.a.example','003'))[0].phase,'released')
await db.exec(`set test.uid='${uid(51)}'`)
const approved=(await editor(2)).releases.find(rec=>rec.code==='003')
await assert.rejects(editor(2,'release',{...approved,destinations:[]},approved),/publisher/)
await db.exec('reset role')
await file(migration)
await db.exec('set role anon')
await assert.rejects(editor())
await assert.rejects(db.query('select * from tvtt_music.releases'))
assert.equal((await feed('music.b.example')).length,2)
assert.deepEqual(await feed('none.example'),[])
console.log('Migration parity, rerun, role isolation, cross-site schedules, conflicts, stale drafts and approvals passed')
}catch(e){console.error(e.message,e.where,e.detail,e.position);process.exitCode=1}
finally{await db.close()}
