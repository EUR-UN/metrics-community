// Tests for the letterboxd community plugin: they run the real plugin against canned RSS and HTTP responses
const ejs = require("ejs")
const path = require("path")
const fs = require("fs")

const RSS = "https://letterboxd.com/someone/rss/"
const POSTER = "https://a.ltrbxd.com/resized/film-poster/parasite.jpg?v=1"

const entry = ({kind = "watch", link = "", title = "Parasite", year = 2019, rating = 4.5, html = ""} = {}) => `
  <item>
    <title>${title}</title>
    <link>${link.replace(/&/g, "&amp;")}</link>
    <guid isPermaLink="false">letterboxd-${kind}-1</guid>
    <letterboxd:filmTitle>${title}</letterboxd:filmTitle>
    <letterboxd:filmYear>${year}</letterboxd:filmYear>
    <letterboxd:memberRating>${rating}</letterboxd:memberRating>
    <description><![CDATA[${html}]]></description>
  </item>`

const feed = (...items) => `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0" xmlns:letterboxd="https://letterboxd.com"><channel><title>Letterboxd</title>${items.join("")}</channel></rss>`

const page = ({name = "Parasite", year = 2019, image = POSTER} = {}) => `<html><head>
<meta property="og:title" content="${name} (${year})">
<script type="application/ld+json">
/* <![CDATA[ */
${JSON.stringify({name, image, description: "Ki-taek's family.", director: [{name: "Bong Joon Ho"}], aggregateRating: {ratingValue: 4.51}})}
/* ]]> */
</script></head></html>`

const ok = data => ({status: 200, headers: {}, data})
const redirect = location => ({status: 302, headers: {location}, data: ""})
const failure = (code, response) => Object.assign(new Error(code), {isAxiosError: true, code, response})

async function run({routes, user = "someone", limit = 4, login = "someone", enabled = true}) {
  const plugin = (await import("../../source/plugins/community/letterboxd/index.mjs")).default
  const requests = []
  const imports = {
    metadata: {plugins: {letterboxd: {enabled: () => enabled, inputs: () => ({user, limit})}}},
    axios: {
      async get(url, options) {
        requests.push(url)
        //Redirects must be checked by the plugin, never followed by the http client
        expect(options.maxRedirects).toBe(0)
        const response = routes[url]
        if (response instanceof Error)
          throw response
        if (!response)
          throw failure("ERR_BAD_REQUEST", {status: 404})
        return response
      },
    },
    sharp: input => ({
      metadata: async () => ({format: `${input}`.startsWith("<svg") ? "svg" : "jpeg"}),
      resize: () => ({jpeg: () => ({toBuffer: async () => Buffer.from("poster")})}),
    }),
    imgb64: async () => "data:image/png;base64,blank",
    htmlunescape: string => string,
    format: {error: error => error},
  }
  const result = await plugin({login, q: {letterboxd: true}, imports, data: {}, account: "user"}, {enabled: true})
  return {result, requests}
}

const encoded = `data:image/jpeg;base64,${Buffer.from("poster").toString("base64")}`
const film = slug => `https://letterboxd.com/film/${slug}/`

describe("Letterboxd plugin", () => {
  test("renders a valid film from a diary entry", async () => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link: "https://letterboxd.com/someone/film/parasite-2019/"}))),
      [film("parasite-2019")]: ok(page()),
      [POSTER]: ok(Buffer.from("jpeg")),
    }})
    expect(requests).toEqual([RSS, film("parasite-2019"), POSTER])
    expect(result.films).toEqual([{
      title: "Parasite",
      year: "2019",
      rating: 4.5,
      communityRating: "4.51",
      director: "Bong Joon Ho",
      description: "Ki-taek's family.",
      link: film("parasite-2019"),
      poster: encoded,
    }])
  })

  test("reads reviews, rewatches and lists, listing each film once", async () => {
    const list = '<ul><li><a href="https://letterboxd.com/film/parasite-2019/">Parasite</a></li><li><a href="https://letterboxd.com/film/memento/">Memento</a></li></ul>'
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(
        entry({kind: "list", link: "https://letterboxd.com/someone/list/favourites/", html: list}),
        entry({kind: "review", link: "https://letterboxd.com/someone/film/heat-1995/1/", title: "Heat", rating: 5}),
        entry({link: "https://letterboxd.com/someone/film/parasite-2019/", rating: 3}),
        entry({link: "https://letterboxd.com/someone/film/parasite-2019/1/", rating: 1}),
      )),
    }})
    expect(result.films.map(({link}) => link)).toEqual([film("parasite-2019"), film("memento"), film("heat-1995")])
    expect(result.films.map(({rating}) => rating)).toEqual([3, 0, 5])
    expect(requests).toHaveLength(4)
  })

  test("ignores film links written inside a review", async () => {
    const {result} = await run({routes: {
      [RSS]: ok(feed(entry({kind: "review", link: "https://letterboxd.com/someone/film/heat-1995/", html: '<a href="https://letterboxd.com/film/memento/">Memento</a>'}))),
    }})
    expect(result.films.map(({link}) => link)).toEqual([film("heat-1995")])
  })

  test.each([
    "https://evil.example/letterboxd.com/film/x/",
    "https://evil.example/?u=https://letterboxd.com/film/x/",
    "https://letterboxd.com.evil.example/film/x/",
    "https://evilletterboxd.com/film/x/",
    "https://letterboxd.com@evil.example/film/x/",
    "https://user:password@letterboxd.com/film/x/",
    "https://letterboxd.com:8443/film/x/",
    "http://letterboxd.com/film/x/",
    "https://letterboxd.com/film/../settings/",
    "https://letterboxd.com/film/x/%2e%2e/%2e%2e/settings/",
    "https://letterboxd.com/someone/list/x/",
    "https://127.0.0.1/film/x/",
    "javascript:alert(1)",
    "not a url",
    "",
  ])("never requests the malicious link %j", async link => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link}), entry({kind: "list", html: `<a href="${link}">X</a>`}))),
    }})
    expect(requests).toEqual([RSS])
    expect(result.films).toEqual([])
  })

  test.each([
    "https://evil.example/poster.jpg",
    "http://a.ltrbxd.com/resized/poster.jpg",
    "https://a.ltrbxd.com.evil.example/resized/poster.jpg",
    "https://user@a.ltrbxd.com/resized/poster.jpg",
    "https://a.ltrbxd.com:8443/resized/poster.jpg",
    "https://169.254.169.254/latest/meta-data/",
    "file:///etc/passwd",
  ])("omits artwork from the untrusted address %j", async image => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: ok(page({image})),
    }})
    expect(requests).toEqual([RSS, film("parasite-2019")])
    expect(result.films[0]).toMatchObject({director: "Bong Joon Ho", poster: "data:image/png;base64,blank"})
  })

  test.each([
    ["the feed", {[RSS]: redirect("https://evil.example/rss/")}],
    ["a film page", {[RSS]: ok(feed(entry({link: film("parasite-2019")}))), [film("parasite-2019")]: redirect("https://evil.example/film/x/")}],
    ["a poster", {[RSS]: ok(feed(entry({link: film("parasite-2019")}))), [film("parasite-2019")]: ok(page()), [POSTER]: redirect("http://127.0.0.1/secret")}],
  ])("does not follow an untrusted redirect from %s", async (_, routes) => {
    const {requests} = await run({routes}).catch(error => {
      expect(error.message).toMatch(/Refused untrusted url|Unexpected/)
      return {requests: []}
    })
    expect(requests.some(url => /evil|127\.0\.0\.1/.test(url))).toBe(false)
  })

  test("follows a redirect which stays on Letterboxd", async () => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("old-slug")}))),
      [film("old-slug")]: redirect("/film/parasite-2019/"),
      [film("parasite-2019")]: ok(page({image: ""})),
    }})
    expect(requests).toEqual([RSS, film("old-slug"), film("parasite-2019")])
    expect(result.films[0].director).toBe("Bong Joon Ho")
  })

  test("stops following a redirect loop", async () => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("loop")}))),
      [film("loop")]: redirect(film("loop")),
    }})
    expect(requests).toHaveLength(5)
    expect(result.films[0].title).toBe("Parasite")
  })

  test("returns no films for an empty feed", async () => {
    const {result, requests} = await run({routes: {[RSS]: ok(feed())}})
    expect(result).toEqual({user: "someone", films: []})
    expect(requests).toEqual([RSS])
  })

  test.each([[0, 0], [1, 1], [10, 2]])("displays at most %i films", async (limit, count) => {
    const {result, requests} = await run({limit, routes: {
      [RSS]: ok(feed(entry({link: film("heat-1995")}), entry({link: film("memento")}))),
    }})
    expect(result.films).toHaveLength(count)
    //A zero limit makes no request at all
    expect(requests).toHaveLength(count ? 1 + count : 0)
  })

  test("omits a poster which is not a raster image", async () => {
    const {result, requests} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: ok(page()),
      [POSTER]: ok(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
    }})
    expect(requests).toEqual([RSS, film("parasite-2019"), POSTER])
    expect(result.films[0]).toMatchObject({director: "Bong Joon Ho", poster: "data:image/png;base64,blank"})
  })

  test("refuses a redirect without a location", async () => {
    const {result} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: {status: 301, headers: {}, data: ""},
    }})
    expect(result.films[0]).toMatchObject({title: "Parasite", director: ""})
  })

  test("reports a network failure on the feed", async () => {
    await expect(run({routes: {[RSS]: failure("ECONNABORTED")}})).rejects.toEqual({error: {message: "Could not reach Letterboxd (ECONNABORTED)"}})
  })

  test("reports an unknown user", async () => {
    await expect(run({routes: {}})).rejects.toMatchObject({response: {status: 404}})
  })

  test("keeps the feed details when a film page cannot be loaded", async () => {
    const {result} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: failure("ECONNRESET"),
    }})
    expect(result.films).toEqual([{title: "Parasite", year: "2019", rating: 4.5, communityRating: "", director: "", description: "", link: film("parasite-2019"), poster: "data:image/png;base64,blank"}])
  })

  test("keeps the film details when its poster cannot be loaded", async () => {
    const {result} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: ok(page()),
      [POSTER]: failure("ECONNRESET"),
    }})
    expect(result.films[0]).toMatchObject({director: "Bong Joon Ho", poster: "data:image/png;base64,blank"})
  })

  test.each(["../settings", "a/b", "user?x=1", "user#x", "@evil.example"])("rejects the username %j without any request", async user => {
    await expect(run({user, routes: {}})).rejects.toEqual({error: {message: "Invalid Letterboxd username"}})
  })

  test("defaults to the GitHub login and does nothing when disabled", async () => {
    const {result} = await run({user: "", login: "someone", routes: {[RSS]: ok(feed())}})
    expect(result.user).toBe("someone")
    expect((await run({enabled: false, routes: {}})).result).toBeNull()
  })

  test.each([
    [{error: {message: "Could not reach Letterboxd (ECONNABORTED)"}}, "Could not reach Letterboxd (ECONNABORTED)"],
    [{user: "someone", films: []}, "No recent films"],
  ])("renders %j with the classic template", (letterboxd, message) => {
    const template = fs.readFileSync(path.join(__dirname, "../../source/templates/classic/partials/letterboxd.ejs"), "utf8")
    expect(ejs.render(template, {plugins: {letterboxd}})).toContain(message)
  })

  test("renders the results with the classic template", async () => {
    const {result} = await run({routes: {
      [RSS]: ok(feed(entry({link: film("parasite-2019")}))),
      [film("parasite-2019")]: ok(page({name: "Fast <&> Furious"})),
      [POSTER]: ok(Buffer.from("jpeg")),
    }})
    const template = fs.readFileSync(path.join(__dirname, "../../source/templates/classic/partials/letterboxd.ejs"), "utf8")
    const rendered = ejs.render(template, {plugins: {letterboxd: result}})
    expect(rendered).toContain("Fast &lt;&amp;&gt; Furious")
    expect(rendered).toContain("Directed by Bong Joon Ho")
    expect(rendered).toContain("4.51/5")
    expect(rendered).toContain(encoded)
  })
})
