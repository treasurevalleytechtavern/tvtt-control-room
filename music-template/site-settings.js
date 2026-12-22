import {host} from './config.js'
// Public design only. Keep the embedded site defaults if preferences are unavailable.
(() => {
  const site = 'music'
  const rpc = 'https://smnvgrxoyqjdaeukvpwm.supabase.co/rest/v1/rpc/artist_site_v1?host='+encodeURIComponent(host)
  function safe(url) {
    try {
      const u = new URL(url)
      return u.protocol === 'https:' && !u.username && !u.password ? u.href : ''
    } catch { return '' }
  }
  function menu(selector, links) {
    const nav = document.querySelector(selector)
    if (!nav || !Array.isArray(links) || !links.length || links.some(l => !safe(l.url) || !l.label)) return
    nav.replaceChildren(...links.map(({label,url}) => {
      const a = document.createElement('a')
      a.textContent = label
      a.href = safe(url)
      if (selector === '.site-nav' && a.hostname === host &&
          (site === 'music' ? a.pathname === '/' : a.pathname.replace(/\/$/,'') === location.pathname.replace(/\/$/,''))) {
        a.setAttribute('aria-current','page')
      }
      return a
    }))
  }
  function line(selector,value) {
    const node = document.querySelector(selector)
    if (node && typeof value === 'string') {
      node.hidden = !value
      node.textContent = value
    }
  }
  function branding(s,campaign) {
    if (!campaign && /^#[a-f0-9]{6}$/i.test(s.accent)) {
      for (const key of ['--accent','--tour-accent','--tour-kicker-color']) {
        document.documentElement.style.setProperty(key,s.accent)
      }
      document.documentElement.classList.add('ob-accent')
    }
    const logo = document.querySelector('.brand img')
    if (logo && safe(s.logo) && !campaign?.logoUrl) {
      const img = new Image()
      img.onload = () => { logo.src = img.src }
      img.src = safe(s.logo)
    }
    const video = document.querySelector('video.background-video')
    if (!video || !safe(s.background) || campaign?.backgroundUrl) return
    const motion = s.backgroundType === 'video'
    const media = document.createElement(motion?'video':'img')
    media.className = 'background-video'
    media.setAttribute('aria-hidden','true')
    if (motion) {
      media.muted = true
      media.loop = true
      media.playsInline = true
      media.preload = 'auto'
    } else media.alt = ''
    media.addEventListener(motion?'loadeddata':'load', () => {
      video.pause()
      video.replaceWith(media)
      if (motion && !matchMedia('(prefers-reduced-motion: reduce)').matches) media.play().catch(()=>{})
    },{once:true})
    media.src = safe(s.background)
  }
  async function apply() {
    const response = await fetch(rpc,{headers:{apikey:'sb_publishable_24Vp3t42YMeyFW10hbqRAw_Zysxr42L'},cache:'no-store',signal:AbortSignal.timeout(7000)})
    if (!response.ok) return
    const all = await response.json()
    const s = all?.[site]
    if (!s) return
    const brand=document.querySelector('.brand')
    const wordmark=brand.querySelector('span')
    wordmark.textContent=all.name
    brand.querySelector('img').addEventListener('load',()=>wordmark.hidden=true)
    menu('.site-nav',s.header)
    menu('.footer-nav',s.footer)
    line('.footer-tagline',all.tagline)
    line('.footer-copy',all.copyright)
    const credit = document.querySelector('.footer-credit')
    if (credit) {
      credit.hidden = !all.credit || !safe(all.creditUrl)
      const a = credit.querySelector('a')
      if (a && !credit.hidden) {
        a.textContent = all.credit
        a.href = safe(all.creditUrl)
      }
    }
    branding(s,null)
  }
  apply().catch(()=>{})
})()
