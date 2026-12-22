import { downloadSite } from './music-package.mjs'
import { release } from './release-preview.mjs'

const home = 'https://oathboundband.com/'
const tour = 'https://tour.oathboundband.com/'
const music = 'https://music.oathboundband.com/'
const link = (label,url) => ({label,url})
const menu = header => ({
  header, footer:[link('Home',home),link('Media',home+'media'),link('Music',home+'music')],
  accent:'',logo:'',background:'',backgroundType:'image'
})
const defaults = {
  tour:menu([link('Home',home),link('Tour',tour),link('Street Team',tour+'street-team/'),link('Past Shows',tour+'past-shows/')]),
  music:menu([link('Home',home),link('Music',music),link('Tour',tour),link('Merch','https://oathbound.bigcartel.com/')]),
  copyright:'Copyright © 2026 Oathbound - All Rights Reserved',
  tagline:'Forged in sound. Bound by oath.',
  credit:'Treasure Valley Tech Tavern',creditUrl:'https://treasurevalleytechtavern.com/'
}
const esc = text => String(text??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const get = (obj,path) => path.split('.').reduce((o,k)=>o?.[k],obj)
function set(obj,path,value){
  const keys=path.split('.'), key=keys.pop()
  keys.reduce((o,k)=>o[k],obj)[key]=value
}
function local(value){
  if(!value) return ''
  const date=new Date(value)
  return new Date(date-date.getTimezoneOffset()*60000).toISOString().slice(0,19)
}
function phase(r){
  if(!r.enabled) return 'Draft'
  if(r.release_at && Date.parse(r.release_at)<=Date.now()) return 'Released'
  if(r.announce_at && Date.parse(r.announce_at)<=Date.now()) return 'Announced'
  return r.teaser ? 'Unlisted' : 'Scheduled'
}
function https(value){
  try { const u=new URL(value); return u.protocol==='https:' && !u.username && !u.password && !/\s/.test(value) }
  catch {return false}
}
export function videoId(value){
  if(!value) return null
  let id=value
  if(https(value)){
    const u=new URL(value)
    if(u.hostname==='youtu.be') id=u.pathname.slice(1)
    else if(/^(www\.|m\.|music\.)?youtube(-nocookie)?\.com$/.test(u.hostname))
      id=u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1]
  }
  if(!id || !/^[\w-]{11}$/.test(id)) throw Error('Use a YouTube watch link or 11-character ID.')
  return id
}
function normalize(draft,sites){
  const d=structuredClone(draft)
  function checkLink(value){
    if(!https(value)) throw Error('Enter a complete HTTPS link. Check '+(value || 'the blank URL')+'.')
  }
  if(sites){
    if(d.credit) checkLink(d.creditUrl)
    for(const name of d.tour?['tour','music']:['music']){
      const s=d[name]
      if(s.accent && !/^#[\da-f]{6}$/i.test(s.accent)) throw Error('Use a six-digit color such as #ffffff.')
      if(s.logo) checkLink(s.logo)
      if(s.background) checkLink(s.background)
      for(const group of [s.header,s.footer]){
        if(!group.length || group.length>8) throw Error('Each menu needs one to eight links.')
        for(const l of group){
          if(!l.label.trim() || l.label.length>40) throw Error('Menu labels must be 1–40 characters.')
          checkLink(l.url)
        }
      }
    }
    return d
  }
  if(!/^\d{3}$/.test(d.code)) throw Error('Enter a three-digit release number.')
  if(d.slug && (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(d.slug) || !/[a-z]/.test(d.slug) || ['assets','public','index'].includes(d.slug)))
    throw Error('Use lowercase letters, numbers and single hyphens for a unique page name.')
  if(d.release_at && (!d.title?.trim() || !d.slug)) throw Error('A scheduled release needs a title and page name.')
  if(d.announce_at && (!d.release_at || Date.parse(d.announce_at)>Date.parse(d.release_at))) throw Error('Set release at or after announcement.')
  if(!d.destinations && d.enabled && !d.release_at && !d.teaser?.trim()) throw Error('Enter a teaser or set a release date before enabling.')
  if(d.cover && !/^\/assets\/[\w.-]+$/.test(d.cover)) checkLink(d.cover)
  if(d.presave) checkLink(d.presave)
  const pairs=d.links.map(({label,url})=>{
    if(!label.trim()) throw Error('Give each streaming link a platform name.')
    checkLink(url)
    return [label.trim(),url]
  })
  d.links=Object.fromEntries(pairs)
  if(Object.keys(d.links).length!==pairs.length) throw Error('Use a different name for each streaming platform.')
  for(const [i,t] of d.tracks.entries()){
    if(!t.title?.trim()) throw Error('Give track '+(i+1)+' a title.')
    if(t.listen) checkLink(t.listen)
    t.youtube=videoId(t.youtube)
    if(t.video_at && !t.youtube) throw Error('Choose a video for track '+(i+1)+' before setting its premiere.')
    t.video_type=t.video_type || 'Official music video'
  }
  return d
}
export function project(r,stage,at){
  if(stage==='teaser') return {phase:stage,code:r.code,message:r.teaser}
  const live=stage==='released'
  const when=r.release_at || new Date().toISOString()
  const date=new Intl.DateTimeFormat('sv-SE',{timeZone:'America/Los_Angeles'}).format(new Date(when))
  return {phase:stage,code:r.code,artist:r.artist,featured:r.featured,title:r.title||'Untitled',kind:r.kind,releaseAt:when,date,
    cover:r.cover?.startsWith('/assets/') ? music+'public'+r.cover : r.cover,
    message:live?r.description:r.announcement,credits:live?r.credits:null,
    links:live?r.links:r.presave?{'Pre-save':r.presave}:{},
    tracks:r.tracks.flatMap((t,i)=>{
      const video=t.youtube && (t.video_at?Date.parse(t.video_at)<=at:live)
      if(!live && !video) return []
      return [{...(live?t:{title:t.title,video_type:t.video_type}),position:i+1,
        youtube:video?t.youtube:null,videoType:t.video_type}]
    })}
}
const button=(action,label,extra='')=>`<button type="button" data-ob="${action}" ${extra}>${esc(label)}</button>`
const releaseTabs=['Release','Tracks','Videos','Publishing','Preview']
const siteTabs=['Tour','Music','Shared footer']
const formats={'image/png':'png','image/jpeg':'jpg','image/webp':'webp','video/mp4':'mp4','video/webm':'webm'}

export function createPublisher(host){
  const dialog=document.createElement('dialog')
  dialog.className='ob-dialog'
  dialog.setAttribute('aria-labelledby','ob-title')
  document.body.append(dialog)
  let client,org,screen,snapshot,previous,draft,sites,tab,dirty,busy,version=0,stage,previewAt
  const id=s=>dialog.querySelector(s)
  let platform,canPublish,legacy,owner,selectedSite,artistFilter='',lastContext,previewSite=''
  let directory=[],pendingPick
  const options=(rows,value,empty='')=>(empty?'<option value="">'+esc(empty)+'</option>':'')+
    rows.map(a=>`<option value="${esc(a.id)}" ${a.id===value?'selected':''}>${esc(a.name)}</option>`).join('')
  const artistName=key=>snapshot.artists?.find(a=>a.id===key)?.name||'Unassigned'
  const website=key=>snapshot.websites?.find(w=>w.id===key)
  const destinations=artist=>snapshot.websites?.filter(w=>w.host && w.artists.includes(artist))||[]
  // Directory membership alone includes tour guests. Only a music site link qualifies a primary.
  const primaryArtists=(data=snapshot)=>data.artists.filter(a=>data.websites.some(w=>w.host && w.artists.includes(a.id)))
  async function otherArtists(state,current){
    const clients=state.data.organizations.filter(o=>o.status==='active' && o.organization_type!=='studio' && o.id!==current &&
      (!state.data.websites?.length || state.data.websites.some(w=>w.organization_id===o.id)))
    const db=state.client
    const results=await Promise.allSettled(clients.map(async o=>{
      const {data,error}=await db.rpc('artist_editor_v1',{client_id:o.id,operation:'read'})
      if(error) throw error
      return primaryArtists(data).map(({id,name})=>({id,name,clientId:o.id,clientName:o.name}))
    }))
    return {rows:results.flatMap(r=>r.value||[]),partial:results.some(r=>r.status==='rejected')}
  }
  function artistPicker(artists){
    const rows=[...directory.filter(a=>a.clientId!==org),...artists.map(a=>({...a,clientId:org,clientName:owner.name}))]
      .sort((a,b)=>a.name.localeCompare(b.name))
    if(!rows.length) return ''
    const choices=rows.map(a=>`<option value="${esc(a.id)}" data-client="${esc(a.clientId)}" ${a.clientId===org&&a.id===artistFilter?'selected':''}>${esc(a.name)}${platform&&a.name!==a.clientName?' · '+esc(a.clientName):''}</option>`)
    return `<label>Artist <select data-filter-artist><option value="">${owner?'All music artists':'Choose an artist'}</option>${choices.join('')}</select></label>`
  }
  const rpc=async args=>{
    const params={client_id:org,...args}
    const db=client
    const {data,error}=await db.rpc('artist_editor_v1',params)
    if(error?.code==='PGRST202' && platform && owner?.slug==='oathbound'){
      const old=await db.rpc('oathbound_editor_v1',params)
      if(!old.error) return old.data
    }
    if(error) throw Error(error.code==='PGRST202'?'Install the artist publishing migration, then refresh.':error.message)
    return data
  }
  function reset(){
    version++
    dialog.close()
    dialog.replaceChildren()
    host.replaceChildren()
    host.hidden=true
    draft=previous=snapshot=client=org=screen=owner=lastContext=selectedSite=null
    dirty=busy=false
    artistFilter=''
    directory=[]
    pendingPick=null
  }
  function siteList(){
    if(legacy) return ''
    const sites=snapshot.websites.map((w,i)=>{
      if(w.host==='music.oathboundband.com' || (!platform&&!w.host)) return ''
      return `<article class="ob-line"><div><strong>${esc(w.name)}</strong>
        <p>${esc(w.host||'No music domain')} · ${esc(w.status)}</p>
        <p>${esc(w.artists.map(artistName).join(', '))}</p></div>
        <div class="actions">${w.host&&platform?button('package:'+i,'Download site ZIP'):''}${button('website:'+i,w.host?'Edit music site':'Connect music site')}</div></article>`
    }).join('')
    return `<h3>Music websites · ${esc(owner.name)}</h3>
      <p>Choose a registered website for each dedicated music domain. DNS and hosting are separate.</p>
      ${sites||'<p>No additional websites. Use New website to register one.</p>'}`
  }
  function schedule(r,d){
    return !d || d.inherit?r:{...r,announce_at:d.announce_at,release_at:d.release_at}
  }
  function labels(r){
    if(legacy) return `<span class="ob-phase">${phase(r)}</span> ${r.enabled?`<a href="${music+r.code}/" target="_blank" rel="noopener">View site ↗</a>`:''}`
    return r.destinations.map(d=>{
      const w=website(d.website_id)
      const status=!w?.artists.includes(r.artist_id)?'Unlinked':w.status!=='active'?w.status:
        d.status==='approved'?phase(schedule(r,d)):d.status
      const label=esc((w?.host||'Unavailable')+' · '+status)
      return ['Released','Announced','Unlisted'].includes(status)?
        `<a href="https://${esc(w.host)}/${r.code}/" target="_blank" rel="noopener">${label} ↗</a>`:
        `<span class="ob-phase">${label}</span>`
    }).join(' ')||'No destinations'
  }
  function list(message=''){
    const both=snapshot.sites && platform?`<div class="ob-line"><div><h2>Oathbound</h2><p>Tour and music navigation, branding and footer</p></div>
        ${button('settings','Edit both sites')}</div>`:''
    if(screen==='websites'){
      host.innerHTML=both+siteList()
    }else if(!owner){
      host.innerHTML=artistPicker([])||'<p>No artists are linked to a music website yet. Connect an artist under Websites.</p>'
    }else{
      const artists=legacy?[]:primaryArtists()
      if(!artists.some(a=>a.id===artistFilter)) artistFilter=''
      host.innerHTML=`<div class="ob-line"><h2>${esc(artistFilter?artistName(artistFilter):owner.name)} · Music</h2>
        ${artistPicker(artists)}
        ${legacy||artists.length?button('new','New release','class="primary"'):''}</div>
        ${!legacy&&!artists.length?'<p>No artists are linked to a music website for this client. A platform administrator can link one under Websites.</p>':''}
        ${snapshot.releases.map((r,i)=>artistFilter && r.artist_id!==artistFilter?'':`<article class="ob-line">
          <div><strong>${legacy?'':esc(artistName(r.artist_id))+' · '}${esc(r.code)} · ${esc(r.title||'Untitled')}</strong>
          <p>${esc(r.kind)} · ${r.tracks.length} tracks · ${r.release_at?esc(new Date(r.release_at).toLocaleString()):'No default release date'}</p>
          <div class="actions">${labels(r)}</div></div>
          ${!canPublish && r.destinations?.some(d=>d.status==='approved')?'Publisher managed':button('edit:'+i,'Edit '+r.code)}</article>`).join('')||'<p>No releases yet.</p>'}
          ${!platform&&canPublish?siteList():''}`
    }
    if(message){
      const p=document.createElement('p')
      p.setAttribute('role','status')
      p.textContent=message
      host.prepend(p)
    }
  }
  host.addEventListener('change',e=>{
    if(!e.target.matches('[data-filter-artist]')) return
    const target=e.target.selectedOptions[0]?.dataset.client
    if(platform && target && target!==org){
      const picker=document.getElementById('client')
      picker.value=target
      if(picker.value!==target) return void show(lastContext,true)
      pendingPick={clientId:target,artist:e.target.value}
      picker.dispatchEvent(new Event('change'))
      return
    }
    artistFilter=e.target.value
    list()
  })
  async function show(state,force=false){
    if(!['music','websites'].includes(state.screen) || (!state.platformAdmin&&!state.member)) return reset()
    const chosen=state.member || state.data?.organizations.find(o=>o.status==='active'&&o.id===state.scope)
    const browse=state.platformAdmin && state.screen==='music' && state.data
    if(!chosen && !browse){
      reset()
      host.hidden=false
      host.textContent=state.data?'Choose an active client to manage website settings.':'Loading…'
      return
    }
    if(!force && client===state.client && org===chosen?.id && screen===state.screen) return
    const selection=pendingPick?.clientId===chosen?.id?pendingPick?.artist:''
    const filter=selection || (org===chosen?.id && client===state.client?artistFilter:'')
    reset()
    const token=version
    lastContext=state
    owner=chosen
    platform=!!state.platformAdmin
    canPublish=platform||['owner','admin'].includes(chosen.role)
    client=state.client
    org=owner?.id
    artistFilter=filter
    screen=state.screen
    host.hidden=false
    host.textContent='Loading music…'
    try{
      const [result,others]=await Promise.all([
        owner?rpc({operation:'read'}):{artists:[],websites:[],releases:[]},
        browse?otherArtists(state,org):{rows:[]}
      ])
      if(token!==version) return
      directory=others.rows
      snapshot=result
      legacy=!result.artists
      list(legacy?'Oathbound is available. Install the multi-artist SQL to connect other artists.':'')
      if(others.partial) host.insertAdjacentHTML('beforeend','<p role="alert">Some artists could not be loaded.</p>'+button('retry','Try again'))
    }catch(e){
      if(token===version) host.innerHTML=`<p role="alert">${esc(e.message)}</p>${button('retry','Try again')}`
    }
  }
  function assignArtist(key){
    draft.artist_id=key
    const numbers=snapshot.releases.filter(r=>r.artist_id===key).map(r=>Number(r.code))
    draft.code=String(Math.max(0,...numbers)+1).padStart(3,'0')
    draft.destinations=destinations(key).filter(w=>w.status==='active').map(w=>({
      website_id:w.id,status:'pending',inherit:true,announce_at:null,release_at:null
    }))
  }
  function open(action){
    const index=action.split(':')[1]
    selectedSite=action.startsWith('website:')?snapshot.websites[index]:null
    sites=!!selectedSite||action==='settings'
    previous=selectedSite || (sites?snapshot.sites:snapshot.releases[index]||null)
    const next=Number(snapshot.releases[0]?.code||0)+1
    if(selectedSite){
      const host=selectedSite.host||selectedSite.suggested||''
      const address='https://'+host+'/'
      const settings=selectedSite.settings?.music?selectedSite.settings:{
        music:{...menu([link('Music',address)]),footer:[link('Music',address)]},
        tagline:'',copyright:'© '+owner.name,credit:defaults.credit,creditUrl:defaults.creditUrl
      }
      draft=structuredClone({...settings,host,link_artist:''})
    }else{
      draft=structuredClone(sites?(previous.tour?previous:defaults):previous||
        {code:String(next).padStart(3,'0'),kind:'EP',enabled:false,links:{},tracks:[]})
    }
    if(!sites){
      draft.links=Object.entries(draft.links).map(([label,url])=>link(label,url))
      if(!legacy){
        if(!previous){
          const linked=primaryArtists()
          if(!linked.length) return
          assignArtist(artistFilter||(linked.length===1?linked[0].id:''))
        }
        draft.featured=(draft.featured||[]).join(', ')
      }
    }
    previewSite=''

    dirty=busy=false
    stage='released'
    previewAt=''
    tab=0
    dialog.innerHTML=`<header><h2 id="ob-title"></h2>${button('close','Close')}</header>
      <div class="ob-tabs"></div><div class="ob-body"></div>
      <div class="ob-save"><span role="status" aria-live="polite"></span>
      ${button('save',selectedSite?'Save music site':sites?'Save both sites':'Save release','class="primary"')}</div>`
    paint()
    dialog.showModal()
  }
  host.addEventListener('click',e=>{
    const a=e.target.closest('[data-ob]')?.dataset.ob
    if(a==='retry') void show(lastContext,true)
    else if(a?.startsWith('package:')) void downloadSite(snapshot.websites[a.split(':')[1]]).catch(e=>list(e.message))
    else if(a && snapshot) open(a)
  })
  function field(path,label,type='text',attrs=''){
    const value=get(draft,path)??''
    if(Array.isArray(type) && value && !type.includes(value)) type=[value,...type]
    const input=type==='area'?`<textarea rows="4" data-key="${path}" ${attrs}>${esc(value)}</textarea>`:
      Array.isArray(type)?`<select data-key="${path}">${type.map(v=>`<option ${value===v?'selected':''}>${esc(v)}</option>`).join('')}</select>`:
      `<input type="${type}" data-key="${path}" value="${esc(type==='datetime-local'?local(value):value)}" ${type==='datetime-local'?'step="1"':''} ${attrs}>`
    return `<label>${esc(label)}${input}</label>`
  }
  function upload(path,video=false){
    if(!platform) return '<p>Use an HTTPS media link. Direct uploads require a platform administrator.</p>'
    return `<label>Upload public media<input type="file" data-upload="${path}" accept="image/jpeg,image/png,image/webp${video?',video/mp4,video/webm':''}"></label>`
  }
  const warning='<p class="ob-warning">Uploads are public immediately, even on a draft. Only upload artwork cleared for public access.</p>'
  const zone=`<p>Times use ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}. Release dates display in Pacific time.</p>`
  function moves(key,i,n){
    return `<div class="actions">${button('up:'+key+':'+i,'↑',`aria-label="Move item ${i+1} up" ${!i?'disabled':''}`)}
      ${button('down:'+key+':'+i,'↓',`aria-label="Move item ${i+1} down" ${i===n-1?'disabled':''}`)}
      ${button('remove:'+key+':'+i,'Remove')}</div>`
  }
  function links(key,label){
    const items=get(draft,key)
    return `<h3>${label}</h3>${items.map((l,i)=>`<div class="ob-links">
      ${field(key+'.'+i+'.label','Label')}${field(key+'.'+i+'.url','HTTPS address','url')}
      ${key==='links'?button('remove:links:'+i,'Remove'):moves(key,i,items.length)}</div>`).join('')}
      ${button('add:'+key,'Add link')}`
  }
  function connection(){
    return `<h3>${esc(selectedSite.name)}</h3><p>Use a dedicated hostname without https:// or a trailing slash. The website must be active to serve music.</p>
      ${field('host','Music domain','text',platform?'placeholder="music.artist.com"':'readonly')}
      <p>Linked artists · ${esc(selectedSite.artists.map(artistName).join(', ')||'None')}</p>
      ${platform?`<label>Link an additional artist<select data-key="link_artist">${options(snapshot.artists.filter(a=>!selectedSite.artists.includes(a.id)),draft.link_artist,'No new link')}</select></label>
      <p>Remove associations in Manage records → Website artists. Removing an association stops its releases from appearing here.</p>`:''}
      <p>Review the Navigation tab before saving. Connecting a domain here does not change DNS.</p>`
  }
  function routing(){
    if(legacy) return ''
    const choices=destinations(draft.artist_id)
    const invalid=draft.destinations.filter(d=>!choices.some(w=>w.id===d.website_id))
    return `<h3>Publish to</h3>
      <p>Only approved destinations publish when enabled. A website can override the dates below. Pending entries stay private.</p>
      ${invalid.map(d=>`<p class="ob-warning">This website is no longer linked. ${button('unlink:'+d.website_id,'Remove destination')}</p>`).join('')}
      ${choices.map(w=>{
        const i=draft.destinations.findIndex(d=>d.website_id===w.id)
        const d=draft.destinations[i], key='destinations.'+i+'.'
        return `<fieldset><legend><label class="checkbox"><input type="checkbox" data-destination="${w.id}" ${d?'checked':''}> ${esc(w.host)} · ${esc(w.status)}</label></legend>
          ${d?`${field(key+'status','Approval',canPublish?['draft','pending','approved','rejected']:['draft','pending'])}
          <label class="checkbox"><input type="checkbox" data-key="${key}inherit" ${d.inherit?'checked':''}> Use default release dates</label>
          ${d.inherit?'':`<div class="ob-grid">${field(key+'announce_at','Site announcement','datetime-local')}${field(key+'release_at','Site release','datetime-local')}</div>`}`:''}</fieldset>`
      }).join('')||'<p class="ob-warning">Choose the artist and connect a music website in Websites. You can save a draft without a destination.</p>'}`
  }
  function artistFields(){
    if(legacy) return ''
    const choices=previous?[{id:previous.artist_id,name:artistName(previous.artist_id)}]:primaryArtists()
    return `<div class="ob-grid"><label>Primary artist<select data-artist ${previous?'disabled':''}>${options(choices,draft.artist_id,'Select artist')}</select></label>
      ${field('featured','Featured artists · comma separated','text','placeholder="Guest artist, Second guest"')}</div>
      <label>Add featured credit<select data-credit>${options(snapshot.artists.filter(a=>a.id!==draft.artist_id),'','Choose an artist or type a guest name above')}</select></label>
      <p>Primary artist and number are permanent. Guest credits do not grant publishing rights. Choose destinations in Publishing.</p>`
  }
  function previewChoices(){
    if(!draft.destinations?.length) return ''
    return `<label>Schedule to preview<select data-preview-site>${options(draft.destinations.map(d=>({id:d.website_id,name:website(d.website_id)?.host||'Unlinked'})),previewSite,'Default dates')}</select></label>`
  }
  function prepare(){
    if(selectedSite){
      const {host,link_artist,...settings}=draft
      if(!/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host)) throw Error('Enter just the lowercase hostname.')
      const checked=normalize(settings,true)
      return {host,website_id:selectedSite.id,link_artist:link_artist||null,settings:checked}
    }
    const data=normalize(draft,sites)
    if(sites||legacy) return data
    if(!data.artist_id || (!previous&&!destinations(data.artist_id).length)) throw Error('Select an artist linked to a music website on Release.')
    data.featured=(data.featured||'').split(',').map(v=>v.trim()).filter(Boolean)
    if(data.enabled&&!data.destinations.length) throw Error('Choose at least one destination or disable publication to keep a draft.')
    for(const d of data.destinations){
      if(d.inherit){ d.announce_at=null;d.release_at=null }
      if(!canPublish&&d.status==='rejected') d.status='pending'
    }
    return data
  }
  function siteForm(){
    if(selectedSite&&tab===0) return connection()
    if(tab===2) return `<h3>${selectedSite?"Music website footer":"Shown on both websites"}</h3>${field('copyright','Copyright line')}${field('tagline','Tagline')}
      ${field('credit','Powered by · name (clear to hide)')}${field('creditUrl','Credit address','url')}`
    const k=tab?'music':'tour'
    return `<p>Changes go live on save. Blank media and color fields use the site defaults. ${tab?'':'Active tour campaigns take priority over default branding.'}</p>
      ${links(k+'.header','Main navigation')}${links(k+'.footer','Footer navigation')}
      <h3>Branding</h3>${warning}<div class="ob-grid">
      ${field(k+'.logo','Logo URL','url')}${upload(k+'.logo')}
      ${field(k+'.background','Background URL','url')}${upload(k+'.background',true)}
      ${field(k+'.backgroundType','Background format',['image','video'])}${field(k+'.accent','Accent color','text','placeholder="#ffffff"')}</div>
      ${selectedSite?'':button('copy:'+k,'Copy footer links to '+(tab?'Tour':'Music'))}`
  }
  function musicForm(){
    if(tab===0) return `${artistFields()}<div class="ob-grid">
      ${field('code','Number · permanent','text',previous?'readonly':'maxlength="3" inputmode="numeric"')}
      ${field('kind','Format',['EP','Album','Single','Live','Compilation'])}
      ${field('title','Release title')}${field('slug','Page name','text','placeholder="until-its-gone"')}
      ${field('cover','Artwork URL or existing asset')}${upload('cover')}</div>${warning}
      ${field('description','Release notes','area')}${field('credits','Credits','area')}
      ${links('links','Streaming platforms')}`
    if(tab===1) return `${draft.tracks.map((track,i)=>{
      const k='tracks.'+i+'.'
      return `<details ${!track.title?'open':''}><summary>${i+1}. ${esc(track.title||'New track')}</summary>
        ${moves('tracks',i,draft.tracks.length)}<div class="ob-grid">
        ${field(k+'title','Track title')}${field(k+'duration','Duration','text','placeholder="3:45"')}</div>
        ${field(k+'listen','Listen URL','url')}${field(k+'lyrics','Lyrics','area')}${field(k+'meaning','Behind the song','area')}</details>`
    }).join('')}${button('add:tracks','Add track')}`
    if(tab===2) return `${zone}<p>Add tracks first. A blank premiere follows the release. Earlier premieres appear once the release is announced.</p>
      ${draft.tracks.map((t,i)=>`<fieldset><legend>${i+1}. ${esc(t.title)}</legend>
        ${field('tracks.'+i+'.youtube','YouTube link or ID')}
        <div class="ob-grid">${field('tracks.'+i+'.video_type','Video label','text','placeholder="Official music video"')}
        ${field('tracks.'+i+'.video_at','Premiere','datetime-local')}</div></fieldset>`).join('')}`
    if(tab===3) return `<label class="checkbox"><input type="checkbox" data-key="enabled" ${draft.enabled?'checked':''}> Enable publication and scheduled changes</label>${routing()}
      <p>Unchecked keeps the entire release private. The numbered URL is guessable. Leave the teaser empty to keep it unavailable until announcement.</p>
      ${field('teaser','Unlisted message','area')}${zone}
      <div class="ob-grid">${field('announce_at','Announcement','datetime-local')}${field('release_at','Full release','datetime-local')}</div>
      ${field('announcement','Announcement message','area')}${field('presave','Pre-save URL','url')}
      <p>Leave announcement blank to go straight to release. Save with both dates empty for a teaser only.</p>`
    return `${previewChoices()}<div class="ob-grid"><label>Preview stage<select data-stage>
      ${['teaser','announced','released'].map(s=>`<option ${stage===s?'selected':''}>${s}</option>`).join('')}
      </select></label><label>Simulate videos at local time<input type="datetime-local" data-at value="${esc(previewAt)}"></label></div>
      <p>Unsaved content preview. The selected stage overrides the schedule. Videos appear as links. ${!draft.release_at?'Today stands in for the missing release date.':''}</p>
      <div class="ob-preview"></div>`
  }
  function preview(){
    const target=id('.ob-preview')
    try{
      const r=structuredClone(schedule(draft,draft.destinations?.find(d=>d.website_id===previewSite)))
      if(!legacy){r.artist=artistName(r.artist_id)==='Oathbound'?null:artistName(r.artist_id);r.featured=(r.featured||'').split(',').map(n=>n.trim()).filter(Boolean)}
      r.links=Object.fromEntries(r.links.map(l=>[l.label,l.url]))
      for(const t of r.tracks) t.youtube=videoId(t.youtube)
      const time=Date.parse(previewAt || (stage==='released'?r.release_at:r.announce_at)) || Date.now()
      if(stage==='teaser' && !r.teaser) throw Error('No teaser message. The numbered link will stay unavailable.')
      target.textContent=''
      const root=target.shadowRoot || target.attachShadow({mode:'open'})
      root.innerHTML='<link rel="stylesheet" href="./ob-preview.css"><main>'+release(project(r,stage,time))+'</main>'
      for(const a of root.querySelectorAll('a')){
        if(a.getAttribute('href').startsWith('#')){
          a.onclick=e=>{e.preventDefault();root.getElementById(a.hash.slice(1))?.scrollIntoView()}
        }else{
          if(a.getAttribute('href')==='/') a.href=legacy?music:('https://'+(website(previewSite||draft.destinations?.[0]?.website_id)?.host||location.hostname)+'/')
          a.target='_blank'
          a.rel='noopener noreferrer'
        }
      }
    }catch(e){
      if(target.shadowRoot) target.shadowRoot.textContent=e.message
      else target.textContent=e.message
    }
  }
  function paint(){
    const tabs=selectedSite?['Connection','Navigation','Footer text']:sites?siteTabs:releaseTabs
    id('#ob-title').textContent=sites?owner.name+' · Websites':(draft.artist_id?artistName(draft.artist_id):owner.name)+' / '+(draft.code||'New release')
    id('.ob-tabs').innerHTML=tabs.map((name,i)=>button('tab:'+i,name,'aria-pressed="'+(tab===i)+'"')).join('')
    id('.ob-body').innerHTML=sites?siteForm():musicForm()
    id('.ob-body').scrollTop=0
    if(!sites && tab===4) preview()
  }
  function notice(text){id('[role=status]').textContent=text}
  function lock(flag){
    busy=flag
    for(const area of dialog.querySelectorAll('.ob-body,.ob-tabs,header,.ob-save button')) area.inert=flag
  }
  function close(){
    if(busy || (dirty && !confirm('Discard unsaved changes?'))) return
    dialog.close()
    dialog.replaceChildren()
    draft=previous=null
    dirty=false
  }
  dialog.oncancel=e=>{e.preventDefault();close()}
  window.addEventListener('beforeunload',e=>{
    if(dirty||busy){e.preventDefault();e.returnValue=true}
  })
  dialog.addEventListener('input',e=>{
    const el=e.target,key=el.dataset.key
    if(busy) return
    if(el.hasAttribute('data-credit') && el.value){
      const names=(draft.featured||'').split(',').map(n=>n.trim()).filter(Boolean)
      draft.featured=[...new Set([...names,artistName(el.value)])].join(', ')
      dirty=true;paint();notice('Unsaved changes');return
    }
    if(el.hasAttribute('data-artist')){assignArtist(el.value);dirty=true;paint();notice('Check the suggested destinations in Publishing.');return}
    if(el.dataset.destination){
      draft.destinations=draft.destinations.filter(d=>d.website_id!==el.dataset.destination)
      if(el.checked) draft.destinations.push({website_id:el.dataset.destination,status:'pending',inherit:true})
      dirty=true;paint();notice('Unsaved destinations');return
    }
    if(!key) return
    let value=el.value
    if(el.type==='checkbox') value=el.checked
    else if(el.type==='datetime-local') value=value?new Date(value).toISOString():null
    else if(!sites && !key.startsWith('links.') && value==='') value=null
    set(draft,key,value)
    if(key.endsWith('.inherit')) paint()
    if(key==='host' && !previous.host){
      for(const group of [draft.music.header,draft.music.footer]) if(group.length===1 && group[0].label==='Music') group[0].url='https://'+value+'/'
    }
    dirty=true
    notice('Unsaved changes')
  })
  dialog.addEventListener('change',async e=>{
    const el=e.target,key=el.dataset.upload
    if(el.hasAttribute('data-preview-site')){previewSite=el.value;preview();return}
    if(el.hasAttribute('data-stage')){stage=el.value;preview();return}
    if(el.hasAttribute('data-at')){previewAt=el.value;preview();return}
    if(!key || busy || !el.files?.length) return
    const file=el.files[0],video=file.type.startsWith('video/')
    if(!formats[file.type] || (video&&!key.endsWith('.background')) || file.size>(video?50:8)*1048576){
      notice('Use JPG, PNG or WebP up to 8 MB, or MP4/WebM up to 50 MB for backgrounds.')
      return
    }
    if(!confirm('This file becomes publicly accessible immediately. Upload it?')){el.value='';return}
    const token=version
    lock(true)
    notice('Uploading…')
    try{
      const bucket=client.storage.from(owner.slug==='oathbound'?'oathbound-campaigns':'tvtt-artist-public')
      const path=(owner.slug==='oathbound'?'art':org)+'/'+crypto.randomUUID()+'.'+formats[file.type]
      const {error}=await bucket.upload(path,file,{contentType:file.type,upsert:false})
      if(token!==version) return
      if(error) throw error
      set(draft,key,bucket.getPublicUrl(path).data.publicUrl)
      if(key.endsWith('.background')) set(draft,key+'Type',video?'video':'image')
      dirty=true
      paint()
      notice('Uploaded. Save to use this file.')
    }catch(err){if(token===version) notice(err.message)}
    finally{if(token===version) lock(false)}
  })
  async function save(){
    const token=version
    try{
      for(const input of dialog.querySelectorAll('input[data-key]')) if(!input.reportValidity()) return
      const data=prepare()
      if(sites && !confirm(selectedSite?'Save this website and publish its settings?':'Publish the navigation, branding and footer settings for both sites now?')) return
      if(!sites && (previous?.enabled || data.enabled) &&
        !confirm('Save '+data.code+'? '+(data.destinations?.map(d=>(website(d.website_id)?.host||'')+' · '+(d.status==='approved'?phase(schedule(data,d)):d.status)).join(' / ')||phase(data))+' Changes to approved pages apply on the next load.')) return
      lock(true)
      notice('Saving…')
      const result=await rpc({operation:selectedSite?'website':sites?'sites':'release',draft:data,previous})
      if(token!==version) return
      snapshot=result
      dirty=false
      lock(false)
      close()
      list(selectedSite?'Music site saved.':sites?'Both websites saved.':data.code+' saved.')
    }catch(e){
      if(token===version) notice(e.code==='23505'?'This domain, artist number or page name is already taken.':e.message)
    }finally{if(token===version) lock(false)}
  }
  dialog.addEventListener('click',e=>{
    const action=e.target.closest('[data-ob]')?.dataset.ob
    if(!action || busy) return
    const [op,key,num]=action.split(':'),i=Number(num)
    if(op==='close') return close()
    if(op==='save') return void save()
    if(op==='tab'){tab=Number(key);paint();return}
    const rows=get(draft,key)
    if(op==='unlink'){draft.destinations=draft.destinations.filter(d=>d.website_id!==key)}
    else if(op==='copy'){
      if(!confirm('Replace the other site’s footer links with these?')) return
      draft[key==='music'?'tour':'music'].footer=structuredClone(rows.footer)
    }else if(op==='add') rows.push(key==='tracks'?{title:'',video_type:'Official music video'}:link('',''))
    else if(op==='remove'){
      if(!confirm('Remove this item when you save?')) return
      rows.splice(i,1)
    }else{
      const j=i+(op==='up'?-1:1)
      ;[rows[i],rows[j]]=[rows[j],rows[i]]
    }
    dirty=true
    const scroll=id('.ob-body').scrollTop
    paint()
    id('.ob-body').scrollTop=scroll
    if(op==='add'){
      const last=id('[data-key="'+key+'.'+(rows.length-1)+(key==='tracks'?'.title':'.label')+'"]')
      last?.focus()
    }
    notice('Unsaved changes')
  })
  return {show,reset}
}
