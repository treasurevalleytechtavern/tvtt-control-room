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
    for(const name of ['tour','music']){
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
  if(d.enabled && !d.release_at && !d.teaser?.trim()) throw Error('Enter a teaser or set a release date before enabling.')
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
  return {phase:stage,code:r.code,title:r.title||'Untitled',kind:r.kind,releaseAt:when,date,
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
  const rpc=async args=>{
    const {data,error}=await client.rpc('oathbound_editor_v1',{client_id:org,...args})
    if(error) throw Error(error.code==='PGRST202'||error.code==='42883'?'Install the Oathbound publishing SQL in Supabase, then refresh.':error.message)
    return data
  }
  function reset(){
    version++
    dialog.close()
    dialog.replaceChildren()
    host.replaceChildren()
    host.hidden=true
    draft=previous=snapshot=client=org=screen=null
    dirty=busy=false
  }
  function list(message=''){
    if(screen==='websites'){
      host.innerHTML=`<div class="ob-line"><div><h2>Oathbound</h2><p>Tour and music navigation, branding and footer</p></div>
        ${button('settings','Edit both sites')}</div>`
    }else{
      host.innerHTML=`<div class="ob-line"><h2>Oathbound · Releases</h2>${button('new','New release','class="primary"')}</div>
        ${snapshot.releases.map((r,i)=>`<article class="ob-line">
          <div><strong>${esc(r.code)} · ${esc(r.title||'Untitled')}</strong>
          <p>${esc(r.kind)} · ${r.tracks.length} tracks · ${r.release_at?esc(new Date(r.release_at).toLocaleString()):'No release date'}</p></div>
          <div class="actions"><span class="ob-phase">${phase(r)}</span>
          ${['Released','Announced','Unlisted'].includes(phase(r))?`<a href="${music+r.code}/" target="_blank" rel="noopener">View site ↗</a>`:''}
          ${button('edit:'+i,'Edit '+r.code)}</div></article>`).join('')||'<p>No releases yet.</p>'}`
    }
    if(message){
      const p=document.createElement('p')
      p.setAttribute('role','status')
      p.textContent=message
      host.prepend(p)
    }
  }
  async function show(state,force=false){
    const owner=state.data?.organizations.find(o=>o.slug==='oathbound'&&o.status==='active')
    const musicPage=state.screen==='music'
    if(!state.platformAdmin || (!musicPage && state.screen!=='websites')) return reset()
    if(!owner || (state.scope && state.scope!==owner.id)){
      reset()
      host.hidden=!musicPage
      host.textContent='Choose Oathbound in the Client menu to manage its music.'
      return
    }
    if(!force && client===state.client && org===owner.id && screen===state.screen) return
    reset()
    const token=version
    client=state.client
    org=owner.id
    screen=state.screen
    host.hidden=false
    host.textContent='Loading Oathbound publishing…'
    try{
      const result=await rpc({operation:'read'})
      if(token!==version) return
      snapshot=result
      list()
    }catch(e){
      if(token===version) host.innerHTML=`<p role="alert">${esc(e.message)}</p>${button('retry','Try again')}`
    }
  }
  function open(action){
    sites=action==='settings'
    previous=sites?snapshot.sites:snapshot.releases[action.split(':')[1]]||null
    const next=Number(snapshot.releases[0]?.code||0)+1
    draft=structuredClone(sites?(previous.tour?previous:defaults):previous||
      {code:String(next).padStart(3,'0'),kind:'EP',enabled:false,links:{},tracks:[]})
    if(!sites) draft.links=Object.entries(draft.links).map(([label,url])=>link(label,url))
    dirty=busy=false
    stage='released'
    previewAt=''
    tab=0
    dialog.innerHTML=`<header><h2 id="ob-title"></h2>${button('close','Close')}</header>
      <div class="ob-tabs"></div><div class="ob-body"></div>
      <div class="ob-save"><span role="status" aria-live="polite"></span>
      ${button('save',sites?'Save both sites':'Save release','class="primary"')}</div>`
    paint()
    dialog.showModal()
  }
  host.addEventListener('click',e=>{
    const a=e.target.closest('[data-ob]')?.dataset.ob
    if(a==='retry') document.getElementById('refresh').click()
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
  function siteForm(){
    if(tab===2) return `<h3>Shown on both websites</h3>${field('copyright','Copyright line')}${field('tagline','Tagline')}
      ${field('credit','Powered by · name (clear to hide)')}${field('creditUrl','Credit address','url')}`
    const k=tab?'music':'tour'
    return `<p>Changes go live on save. Blank media and color fields use the site defaults. ${tab?'':'Active tour campaigns take priority over default branding.'}</p>
      ${links(k+'.header','Main navigation')}${links(k+'.footer','Footer navigation')}
      <h3>Branding</h3>${warning}<div class="ob-grid">
      ${field(k+'.logo','Logo URL','url')}${upload(k+'.logo')}
      ${field(k+'.background','Background URL','url')}${upload(k+'.background',true)}
      ${field(k+'.backgroundType','Background format',['image','video'])}${field(k+'.accent','Accent color','text','placeholder="#ffffff"')}</div>
      ${button('copy:'+k,'Copy footer links to '+(tab?'Tour':'Music'))}`
  }
  function musicForm(){
    if(tab===0) return `<div class="ob-grid">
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
    if(tab===3) return `<label class="checkbox"><input type="checkbox" data-key="enabled" ${draft.enabled?'checked':''}> Enable publication and scheduled changes</label>
      <p>Unchecked keeps the entire release private. The numbered URL is guessable. Leave the teaser empty to keep it unavailable until announcement.</p>
      ${field('teaser','Unlisted message','area')}${zone}
      <div class="ob-grid">${field('announce_at','Announcement','datetime-local')}${field('release_at','Full release','datetime-local')}</div>
      ${field('announcement','Announcement message','area')}${field('presave','Pre-save URL','url')}
      <p>Leave announcement blank to go straight to release. Save with both dates empty for a teaser only.</p>`
    return `<div class="ob-grid"><label>Preview stage<select data-stage>
      ${['teaser','announced','released'].map(s=>`<option ${stage===s?'selected':''}>${s}</option>`).join('')}
      </select></label><label>Simulate videos at local time<input type="datetime-local" data-at value="${esc(previewAt)}"></label></div>
      <p>Unsaved content preview. The selected stage overrides the schedule. Videos appear as links. ${!draft.release_at?'Today stands in for the missing release date.':''}</p>
      <div class="ob-preview"></div>`
  }
  function preview(){
    const target=id('.ob-preview')
    try{
      const r=structuredClone(draft)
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
          if(a.getAttribute('href')==='/') a.href=music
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
    const tabs=sites?siteTabs:releaseTabs
    id('#ob-title').textContent=sites?'Oathbound · Websites':'Oathbound / '+(draft.code||'New release')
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
    if(!key || busy) return
    let value=el.value
    if(el.type==='checkbox') value=el.checked
    else if(el.type==='datetime-local') value=value?new Date(value).toISOString():null
    else if(!sites && !key.startsWith('links.') && value==='') value=null
    set(draft,key,value)
    dirty=true
    notice('Unsaved changes')
  })
  dialog.addEventListener('change',async e=>{
    const el=e.target,key=el.dataset.upload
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
      const bucket=client.storage.from('oathbound-campaigns')
      const path='art/'+crypto.randomUUID()+'.'+formats[file.type]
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
      const data=normalize(draft,sites)
      if(sites && !confirm('Publish the navigation, branding and footer settings for both sites now?')) return
      if(!sites && (previous?.enabled || data.enabled) &&
        !confirm('Save '+data.code+' as '+phase(data)+'? Public changes take effect on the next page load.')) return
      lock(true)
      notice('Saving…')
      const result=await rpc({operation:sites?'sites':'release',draft:data,previous})
      if(token!==version) return
      snapshot=result
      dirty=false
      lock(false)
      close()
      list(sites?'Both websites saved.':data.code+' saved · '+phase(data))
    }catch(e){
      if(token===version) notice(e.code==='23505'?'This page name is already taken.':e.message)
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
    if(op==='copy'){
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
