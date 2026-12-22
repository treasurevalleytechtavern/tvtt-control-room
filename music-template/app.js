import './site-settings.js'
import {page} from './music.js'

// GitHub serves either a project path or the custom domain root.
const root = new URL('.', import.meta.url)
const route = location.pathname.slice(root.pathname.length).replace(/(^|\/)index\.html$/, '').replace(/\/$/, '')
const request = new Request(location.origin + '/' + route)
const response = await page(request)
const doc = new DOMParser().parseFromString(await response.text(),'text/html')
document.title = doc.title
for (const selector of ['meta[name="robots"]','meta[name="description"]','link[rel="canonical"]']) {
  document.head.querySelector(selector)?.remove()
  const next = doc.head.querySelector(selector)
  if(next) document.head.append(next)
}
const main = doc.querySelector('main')
for(const a of main.querySelectorAll('a[href^="/"]')) {
  a.href = new URL(a.getAttribute('href').slice(1), root)
}
for(const img of main.querySelectorAll('img[src^="/assets/"]')) {
  img.src = new URL('public'+img.getAttribute('src'),root)
}
document.querySelector('main').replaceWith(main)
if(location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView()
