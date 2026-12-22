// Small uncompressed ZIP for a GitHub Pages project. No credentials or draft rows.
function zip(files) {
  const enc=new TextEncoder()
  const parts=[],directory=[]
  let offset=0
  for(const [name,text] of Object.entries(files)){
    const bytes=enc.encode(text),path=enc.encode(name)
    let crc=-1
    for(const b of bytes){
      crc^=b
      for(let i=0;i<8;i++) crc=(crc>>>1)^((crc&1)?0xedb88320:0)
    }
    const local=new Uint8Array(30)
    const view=new DataView(local.buffer)
    view.setUint32(0,0x04034b50,true)
    view.setUint16(4,20,true)
    view.setUint16(12,33,true)
    view.setUint32(14,~crc,true)
    view.setUint32(18,bytes.length,true)
    view.setUint32(22,bytes.length,true)
    view.setUint16(26,path.length,true)
    const central=new Uint8Array(46)
    const entry=new DataView(central.buffer)
    entry.setUint32(0,0x02014b50,true)
    entry.setUint16(4,20,true)
    central.set(local.subarray(4),6)
    entry.setUint32(42,offset,true)
    parts.push(local,path,bytes)
    directory.push(central,path)
    offset+=local.length+path.length+bytes.length
  }
  const end=new DataView(new ArrayBuffer(22))
  end.setUint32(0,0x06054b50,true)
  end.setUint16(8,directory.length/2,true)
  end.setUint16(10,directory.length/2,true)
  end.setUint32(12,directory.reduce((sum,p)=>sum+p.length,0),true)
  end.setUint32(16,offset,true)
  return new Blob([...parts,...directory,end.buffer],{type:'application/zip'})
}

export async function downloadSite({host,name}){
  if(!/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(host)) throw Error('Connect a valid hostname first.')
  const files={
    'CNAME':host+'\n','.nojekyll':'','package.json':'{"private":true,"type":"module"}\n',
    'config.js':'export const host='+JSON.stringify(host)+', siteName='+JSON.stringify(name)+'\n',
    'robots.txt':'User-agent: *\nAllow: /\nSitemap: https://'+host+'/sitemap.xml\n',
    'sitemap.xml':'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://'+host+'/</loc></url></urlset>\n',
    'README.md':'# Music website\n\nPublish the full folder including .github/workflows on the main branch with GitHub Pages at the repository root. Confirm '+host+' as the custom domain, configure DNS at your provider and enable HTTPS. Run Refresh music pages under Actions after enabling Pages. Manage all release data, navigation and branding in Control Room. Never commit private artwork or release notes.\n'
  }
  const assets={'app.js':'app.js','music.js':'music.js','site-settings.js':'site-settings.js','public/style.css':'style.css',
    'build.mjs':'build.mjs','.github/workflows/refresh.yml':'refresh.txt','index.html':'shell.txt'}
  await Promise.all(Object.entries(assets).map(async ([dest,src])=>{
    const res=await fetch(new URL('./music-template/'+src,import.meta.url),{cache:'no-store'})
    if(!res.ok) throw Error('Could not load '+src)
    files[dest]=await res.text()
  }))
  const nameHTML=name.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
  files['index.html']=files['index.html'].replaceAll('SITE_TITLE',()=>nameHTML)
  files['404.html']=files['index.html'].replace('<head>','<head><base href="/"><meta name="robots" content="noindex,nofollow">')
  const a=document.createElement('a')
  a.download=host+'.zip'
  a.href=URL.createObjectURL(zip(files))
  a.click()
  setTimeout(()=>URL.revokeObjectURL(a.href),30000)
}
