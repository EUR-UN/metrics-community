const film = "https://letterboxd.com/film/example/"
const feed = "https://letterboxd.com/fixture/rss/"
const poster = "https://a.ltrbxd.com/resized/poster.jpg"
const html = (image = poster) => '<meta property="og:image" content="'+image+'"><meta property="og:title" content="Example — Letterboxd"><span class="number">2026</span>'
const entry = (url, title="Example") => '<item><guid>letterboxd-diary-fixture-'+title+'</guid><link>'+url.replace(/&/g,"&amp;")+'</link><title>'+title+'</title><letterboxd:filmTitle>'+title+'</letterboxd:filmTitle></item>'
const xml = items => '<?xml version="1.0"?><rss version="2.0" xmlns:letterboxd="https://letterboxd.com"><channel><title>Fixture</title><link>https://letterboxd.com/fixture/</link><description>Fixture</description>'+items.join("")+'</channel></rss>'
async function execute(items, replies={}, options={}) {
  const {default:plugin}=await import("../../source/plugins/community/letterboxd/index.mjs")
  const axios={get:jest.fn(async url=>{
    if(url===feed) return {data:xml(items)}
    if(Object.hasOwn(replies,url)){
      const result=replies[url]
      if(result instanceof Error) throw result
      return result
    }
    throw new Error("Unexpected request "+url)
  })}
  const imports={axios,metadata:{plugins:{letterboxd:{enabled:()=>true,inputs:()=>({user:"fixture",limit:4,...options})}}},format:{error:e=>e}}
  return {result:await plugin({login:"fixture",q:{letterboxd:true},imports},{enabled:true}),axios}
}
describe("Letterboxd plugin network boundary",()=>{
  test("normalizes diary and list URLs, deduplicates, and embeds a verified raster",async()=>{
    const bytes=Buffer.from([255,216,255,224,1,2])
    const {result,axios}=await execute([
      entry("https://letterboxd.com/fixture/film/example/2/?x=1"),
      '<item><title>List</title><description><![CDATA[<a href="https://letterboxd.com/film/example/">Example</a>]]></description></item>'
    ],{[film]:{data:html()},[poster]:{data:bytes,headers:{"content-type":"image/jpeg"}}})
    expect(result.films).toHaveLength(1)
    expect(result.films[0]).toMatchObject({title:"Example",year:"2026",link:film,poster:"data:image/jpeg;base64,"+bytes.toString("base64")})
    expect(axios.get.mock.calls.map(([url])=>url)).toEqual([feed,film,poster])
    for(const [,config] of axios.get.mock.calls) expect(config).toMatchObject({maxRedirects:0,timeout:10000,maxContentLength:2097152})
  })
  test("collects a list-only film from the actual RSS content parser",async()=>{
    const {result,axios}=await execute(['<item><title>List</title><description><![CDATA[<a href="https://letterboxd.com/film/example/">Example</a>]]></description></item>'],{[film]:{data:html("")}})
    expect(result.films).toHaveLength(1)
    expect(result.films[0]).toMatchObject({title:"Example",link:film,poster:""})
    expect(axios.get.mock.calls.map(([url])=>url)).toEqual([feed,film])
  })
  test("does not fetch attacker hosts, credentials, non-HTTPS URLs, ports or unrelated paths",async()=>{
    const bad=["https://letterboxd.com.attacker.invalid/film/example/","https://letterboxd.com@attacker.invalid/film/example/","https://user@letterboxd.com/film/example/","http://letterboxd.com/film/example/","https://letterboxd.com:8443/film/example/","https://letterboxd.com/other/example/","https://attacker.invalid/letterboxd.com/film/example/"]
    const {result,axios}=await execute(bad.map((url,i)=>entry(url,"Bad"+i)))
    expect(result.films).toEqual([])
    expect(axios.get).toHaveBeenCalledTimes(1)
  })
  test("rejects foreign poster URLs without losing the film",async()=>{
    const {result,axios}=await execute([entry(film)],{[film]:{data:html("https://attacker.invalid/poster.jpg")}})
    expect(result.films[0]).toMatchObject({title:"Example",poster:""})
    expect(axios.get).toHaveBeenCalledTimes(2)
  })
  test("rejects SVG and misleading MIME types, keeps metadata",async()=>{
    for(const response of [{data:Buffer.from("<svg/>"),headers:{"content-type":"image/svg+xml"}},{data:Buffer.from("<svg/>"),headers:{"content-type":"image/png"}}]){
      const {result}=await execute([entry(film)],{[film]:{data:html()},[poster]:response})
      expect(result.films[0]).toMatchObject({title:"Example",year:"2026",poster:""})
    }
  })
  test("retains diary metadata on page failure and handles empty/zero limits",async()=>{
    const {result}=await execute([entry(film)],{[film]:new Error("fixture unavailable")})
    expect(result.films[0]).toMatchObject({title:"Example",link:film,poster:""})
    expect((await execute([])).result.films).toEqual([])
    const zero=await execute([entry(film)],{},{limit:0})
    expect(zero.result.films).toEqual([])
    expect(zero.axios.get).not.toHaveBeenCalled()
  })
  test("invalid username is rejected before fetching",async()=>{
    await expect(execute([],{},{user:"../other"})).rejects.toThrow("Invalid Letterboxd username")
  })
})
