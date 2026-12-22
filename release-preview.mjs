// Mirrors public track and release markup. Keep video previews private until a link is clicked.
const escape = value => String(value ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;')
  .replaceAll('>','&gt;').replaceAll('"','&quot;')
const url = value => /^https:\/\//i.test(value) || /^\/assets\/[\w.-]+$/.test(value) ? escape(value) : ''
const date = r => new Date(r.date+'T12:00Z').toLocaleDateString('en-US',
  {month:'long',day:'numeric',year:'numeric',timeZone:'UTC'})
const label = r => `<p class="tag">${r.artist?escape(r.artist):"OB"} / ${escape(r.code)} &nbsp; · &nbsp; ${escape(r.kind)} &nbsp; · &nbsp; ${r.phase==='announced'?'Out ':''}<time datetime="${escape(r.releaseAt)}">${date(r)}</time></p>`
const cover = r => url(r.cover) ? `<img class="art" src="${url(r.cover)}" alt="${escape(r.title)} cover">` : `<div class="art placeholder">${escape(r.code)}</div>`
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
export function release(r) {
  if(r.phase==='teaser') return `<section class="teaser"><p class="tag">Oathbound / Unlisted</p>
    <h1>${escape(r.code)}</h1><p>${escape(r.message)}</p></section>`
  const videos = r.tracks.filter(t=>t.youtube)
  return `<a class="back" href="/">← Discography</a>
    <section class="hero">${cover(r)}<div>${label(r)}<h1>${escape(r.title)}</h1>
    ${r.featured?.length?`<p class="tag">Featuring ${escape(r.featured.join(", "))}</p>`:""}
    <p>${escape(r.message)}</p><div class="links">${Object.entries(r.links).map(([name,href])=>
      url(href) ? `<a href="${url(href)}">${escape(name)} ↗</a>` : '').join('')}</div>
    ${videos.length?'<a class="jump" href="#videos">Music videos ↓</a>':''}</div></section>
    ${r.phase==='released' && r.tracks.length ? `<section><h2>Track list</h2><ol>${r.tracks.map(track).join('')}</ol></section>`:''}
    ${videos.length?`<section id="videos"><h2>Music videos</h2><div class="grid">${videos.map(t=>`
      <article id="video-${t.position}">
      <p class="tag">${escape(t.videoType)}</p><h3><a href="https://youtu.be/${escape(t.youtube)}">${escape(t.title)} ↗</a></h3></article>`).join('')}</div></section>`:''}
    ${r.credits?`<p class="credits">${escape(r.credits)}</p>`:''}`
}
