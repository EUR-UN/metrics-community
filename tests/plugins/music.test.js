const {JSDOM} = require("jsdom")

describe("Music playlist DOM extraction", () => {
  async function extract(provider, markup) {
    const {extractPlaylistTracks} = await import("../../source/plugins/music/index.mjs")
    const dom = new JSDOM(provider === "apple" ? "<embed-root></embed-root>" : markup, {runScripts:"outside-only"})
    if (provider === "apple")
      dom.window.document.querySelector("embed-root").attachShadow({mode:"open"}).innerHTML = '<div class="audio-tracklist">'+markup+'</div>'
    try {
      // Execute the actual self-contained production Puppeteer callback in a DOM.
      return dom.window.eval("("+extractPlaylistTracks.toString()+")") (provider)
    }
    finally { dom.window.close() }
  }
  function markup(provider, items) {
    return provider === "apple" ? items.map(([name,artist])=>'<embed-audio-tracklist-item><div class="audio-tracklist-item__metadata"><h3>'+name+'</h3><h4>'+artist+'</h4></div></embed-audio-tracklist-item>').join("") :
      "<ol>"+items.map(([name,artist])=>"<li><h3>"+name+"</h3><h4>"+artist+"</h4></li>").join("")+"</ol>"
  }
  for(const provider of ["apple","spotify"]) {
    test(provider+" removes only marked badge descendants",async()=>{
      const rows=await extract(provider,markup(provider,[
        ['Song <span class="explicit-badge">Explicit Content</span>','Artist <span aria-label="Explicit">Explicit</span>'],
        ['My Song Explicit','Explicit'],
        ['Explicit Content','Band Explicit Content'],
        ['Song <span>Explicit</span>','No badge'],
      ]))
      expect(rows.map(({name,artist})=>[name,artist])).toEqual([
        ["Song","Artist"],["My Song Explicit","Explicit"],["Explicit Content","Band Explicit Content"],["Song Explicit","No badge"],
      ])
    })
    test(provider+" preserves nested title text and tolerates missing artwork",async()=>{
      const rows=await extract(provider,markup(provider,[['<a>Explicit</a> <svg aria-label="Explicit"><title>Explicit</title></svg>','']]))
      expect(rows[0].name).toBe("Explicit")
      expect(rows[0].artist).toBe("")
    })
  }
})
