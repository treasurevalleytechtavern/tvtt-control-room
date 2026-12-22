import {host,siteName} from './config.js'
const origin='https://'+host
const rpc = 'https://smnvgrxoyqjdaeukvpwm.supabase.co/rest/v1/rpc/artist_music_v1'
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;')
const url = value => /^https:\/\//i.test(value) || /^\/assets\/[\w.-]+$/.test(value) ? escape(value) : ''
const path = r => '/' + (r.slug || r.code) + '/'
const date = r => new Date(r.date+'T12:00Z').toLocaleDateString('en-US',
  {month:'long',day:'numeric',year:'numeric',timeZone:'UTC'})
const label = r => `<p class="tag">${r.artist?escape(r.artist):escape(siteName)} / ${r.code} &nbsp; · &nbsp; ${escape(r.kind)} &nbsp; · &nbsp; ${r.phase==='announced'?'Out ':''}<time datetime="${escape(r.releaseAt)}">${date(r)}</time></p>`
const cover = r => url(r.cover) ? `<img class="art" src="${url(r.cover)}" alt="${escape(r.title)} cover">` : `<div class="art placeholder">${r.code}</div>`
function catalog(rows) {
  return `<h1>Discography</h1><div class="grid">${rows.map(r=>`
    <a class="record" href="${path(r)}">${cover(r)}${label(r)}
    <h2>${escape(r.title)} <span aria-hidden="true">↗</span></h2></a>`).join('') || '<p>No releases yet.</p>'}</div>`
}
function track(t) {
  const head = `<span class="number">${String(t.position).padStart(2,'0')}</span>
    <strong>${escape(t.title)}</strong><span class="number">${escape(t.duration)}</span>`
  const notes = (t.meaning ? `<h3>Behind the song</h3><p>${escape(t.meaning)}</p>` : '') +
    (t.lyrics ? `<h3>Lyrics</h3><p>${escape(t.lyrics)}</p>` : '') +
    (url(t.listen) ? `<a href="${url(t.listen)}">Listen ↗</a> ` : '') +
    (t.youtube ? `<a href="#video-${t.position}">Watch video ↓</a>` : '')
  return `<li id="track-${t.position}">${notes ?
    `<details><summary>${head}</summary><div class="notes">${notes}</div></details>` :
    `<div class="row">${head}</div>`}</li>`
}
function release(r) {
  if(r.phase==='teaser') return `<section class="teaser"><p class="tag">Unlisted</p>
    <h1>${r.code}</h1><p>${escape(r.message)}</p></section>`
  const videos = r.tracks.filter(t=>t.youtube)
  return `<a class="back" href="/">← Discography</a>
    <section class="hero">${cover(r)}<div>${label(r)}<h1>${escape(r.title)}</h1>
    ${r.featured?.length?`<p class="tag">Featuring ${escape(r.featured.join(", "))}</p>`:""}
    <p>${escape(r.message)}</p><div class="links">${Object.entries(r.links).map(([name,href])=>
      url(href) ? `<a href="${url(href)}">${escape(name)} ↗</a>` : '').join('')}</div>
    ${videos.length?'<a class="jump" href="#videos">Music videos ↓</a>':''}</div></section>
    ${r.phase==='released' && r.tracks.length ? `<section><h2>Track list</h2><ol>${r.tracks.map(track).join('')}</ol></section>`:''}
    ${videos.length?`<section id="videos"><h2>Music videos</h2><div class="grid">${videos.map(t=>`
      <article id="video-${t.position}"><iframe loading="lazy" title="${escape(t.title)}"
      src="https://www.youtube-nocookie.com/embed/${escape(t.youtube)}" allowfullscreen></iframe>
      <p class="tag">${escape(t.videoType)}</p><h3><a href="https://youtu.be/${escape(t.youtube)}">${escape(t.title)} ↗</a></h3></article>`).join('')}</div></section>`:''}
    ${r.credits?`<p class="credits">${escape(r.credits)}</p>`:''}`
}
export async function read(route) {
  const response = await fetch(rpc,{method:'POST',headers:{'Content-Type':'application/json',
    apikey:'sb_publishable_24Vp3t42YMeyFW10hbqRAw_Zysxr42L'},body:JSON.stringify({route,host}),signal:AbortSignal.timeout(7000)})
  if(!response.ok) throw Error('Feed unavailable')
  return response.json()
}
export async function page(request, feed=read) {
  const {pathname,hostname} = new URL(request.url)
  const route = pathname.slice(1).replace(/\/$/,'')
  const headers = {'Cache-Control':'no-store','Content-Type':'text/html; charset=utf-8'}
  let rows=[], status=200
  try {
    if(route==='sitemap.xml'){
      const paths=['/',...(await feed('')).filter(r=>r.slug).map(path)]
      return new Response(`<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p=>`<url><loc>${origin+p}</loc></url>`).join('')}</urlset>`,
        {headers:{...headers,'Content-Type':'application/xml'}})
    }
    if(!/^(?:[a-z0-9]+(?:-[a-z0-9]+)*)?$/.test(route)) status=404
    else rows=await feed(route)
    if(route && !rows.length) status=404
  } catch { status=503 }
  const r=route && rows[0]
  const canonical=origin+(r?path(r):'/')
  const title=escape(status===503?'Music temporarily unavailable':status===404?'Release not found':r?r.title||r.code:'Discography')
  const desc=escape(r?.message || 'Explore music releases, track lists, lyrics and official music videos.')
  const hidden=status!==200 || hostname!==new URL(origin).hostname || (r && !r.slug)
  if(hidden) headers['X-Robots-Tag']='noindex, nofollow'
  if(status===503) headers['Retry-After']='60'
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${title} | ${escape(siteName)}</title><meta name="description" content="${desc}">
    ${hidden?'<meta name="robots" content="noindex,nofollow">':`<link rel="canonical" href="${canonical}">`}
    <meta property="og:title" content="${title} | ${escape(siteName)}"><meta property="og:description" content="${desc}">
    <meta property="og:url" content="${canonical}">
    ${url(r?.cover)?`<meta property="og:image" content="${new URL(r.cover.startsWith("/assets/")?"/public"+r.cover:r.cover,origin)}">`:''}
    <link rel="stylesheet" href="/style.css"></head>
    <body><video class="background-video" muted playsinline aria-hidden="true"></video>
    <div class="background-overlay"></div><header class="site-header">
    <a class="brand" href="${origin}/"><img alt="${escape(siteName)}"><span>${escape(siteName)}</span></a>
    <nav class="site-nav" aria-label="Main navigation"><a href="/" aria-current="page">Music</a></nav></header>
    <main>${status!==200?`<h1>${title}</h1><a href="/">Return to music</a>`:r?release(r):catalog(rows)}</main>
    <footer class="site-footer">
      <p class="footer-copy">© ${escape(siteName)}</p><nav class="footer-nav" aria-label="Website links"></nav>
      <div class="footer-rule" aria-hidden="true"></div><p class="footer-tagline"></p>
      <p class="footer-credit" hidden>Powered by <a></a></p></footer></body></html>`,{status,headers})
}
