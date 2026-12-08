//Imports
import rss from "rss-parser"

//Hosts the plugin is allowed to contact
const SITE = "letterboxd.com"
const CDN = "a.ltrbxd.com"

//Setup
export default async function({login, q, imports, data, account}, {enabled = false, extras = false} = {}) {
  //Plugin execution
  try {
    //Check if plugin is enabled and requirements are met
    if ((!q.letterboxd) || (!imports.metadata.plugins.letterboxd.enabled(enabled, {extras})))
      return null

    //Load inputs
    let {user, limit} = imports.metadata.plugins.letterboxd.inputs({data, account, q})
    if (!user)
      user = login
    if (!/^[\w-]+$/.test(user))
      throw {error: {message: "Invalid Letterboxd username"}}
    if (!(limit > 0))
      return {user, films: []}

    //Load rss feed
    const source = `https://${SITE}/${user}/rss/`
    console.debug(`metrics/compute/${login}/plugins > letterboxd > fetching RSS from ${source}`)
    const feed = await get(imports, source, {host: SITE, path: /^\/[\w-]+\/rss\/?$/, responseType: "text"}).catch(error => {
      if ((error.isAxiosError) && (!error.response))
        throw {error: {message: `Could not reach Letterboxd (${error.code})`}}
      throw error
    })
    const parser = new rss({customFields: {item: [["letterboxd:filmTitle", "filmTitle"], ["letterboxd:filmYear", "filmYear"], ["letterboxd:memberRating", "memberRating"]]}}) //eslint-disable-line new-cap
    const {items} = await parser.parseString(feed)

    //Collect films from diary entries and from list entries, in feed order
    const entries = new Map()
    for (const item of items) {
      const kind = item.guid?.match(/^letterboxd-(watch|review|diary|list)-/)?.[1]
      if (kind === "list") {
        for (const [, link, title] of (item.content ?? "").matchAll(/href="([^"]+)"[^>]*>([^<]+)<\/a>/g)) {
          const slug = film(link)
          if ((slug) && (!entries.has(slug)))
            entries.set(slug, {title: imports.htmlunescape(title.trim().replace(/&#039;/g, "'")), year: "", rating: 0})
        }
      }
      else if (kind) {
        const slug = film(item.link)
        //Diary details take precedence over list ones, and the most recent diary entry over older ones
        if ((slug) && (!entries.get(slug)?.logged))
          entries.set(slug, {title: item.filmTitle || item.title || "", year: item.filmYear || "", rating: Number(item.memberRating) || 0, logged: true})
      }
    }
    console.debug(`metrics/compute/${login}/plugins > letterboxd > found ${entries.size} films`)

    //Load film details
    const films = []
    for (const [slug, {title, year, rating}] of entries) {
      if (films.length >= limit)
        break
      const link = `https://${SITE}/film/${slug}/`
      let details = {}
      try {
        console.debug(`metrics/compute/${login}/plugins > letterboxd > fetching ${link}`)
        details = parse(await get(imports, link, {host: SITE, path: /^\/film\/[a-z0-9-]+\/$/, responseType: "text"}))
      }
      catch (error) {
        console.debug(`metrics/compute/${login}/plugins > letterboxd > failed to fetch ${link}: ${error.message}`)
      }
      films.push({
        title: details.title || title,
        year: details.year || year,
        rating,
        communityRating: details.communityRating || "",
        director: details.director || "",
        description: details.description || "",
        link,
        poster: await artwork(imports, details.poster),
      })
    }

    //Results
    return {user, films}
  }
  //Handle errors
  catch (error) {
    throw imports.format.error(error)
  }
}

/**Whether an url is a plain https url on the expected host */
function trusted(url, host) {
  return (url.protocol === "https:") && (url.host === host) && (!url.username) && (!url.password)
}

/**Film slug of a Letterboxd film or diary link, or null if the link is anything else */
function film(link) {
  try {
    const url = new URL(link)
    if (!trusted(url, SITE))
      return null
    //Either /film/<slug>/ or /<user>/film/<slug>/, followed by a number for rewatches
    return url.pathname.match(/^(?:\/[\w-]+)?\/film\/([a-z0-9-]+)(?:\/\d+)?\/?$/)?.[1] ?? null
  }
  catch {
    return null
  }
}

/**Get request which only follows redirects staying on the expected host and path */
async function get(imports, link, {host, path, ...options}) {
  let url = new URL(link)
  for (let redirects = 0; redirects <= 3; redirects++) {
    if ((!trusted(url, host)) || (!path.test(url.pathname)))
      throw new Error(`Refused untrusted url ${url.href}`)
    const {status, headers, data} = await imports.axios.get(url.href, {
      headers: {"User-Agent": "Mozilla/5.0 (compatible; Metrics/3.0)"},
      timeout: 10000,
      maxContentLength: 5 * 1024 * 1024,
      ...options,
      maxRedirects: 0,
      validateStatus: status => (status >= 200) && (status < 400),
    })
    if (status < 300)
      return data
    if (!headers?.location)
      throw new Error(`Redirect without location for ${url.href}`)
    url = new URL(headers.location, url)
  }
  throw new Error(`Too many redirects for ${link}`)
}

/**Film details from the structured data of a film page */
function parse(html) {
  const json = html.match(/<script type="application\/ld\+json">\s*(?:\/\* <!\[CDATA\[ \*\/)?([\s\S]*?)(?:\/\* \]\]> \*\/)?\s*<\/script>/)?.[1]
  if (!json)
    return {}
  const {name, image, description, director = [], aggregateRating} = JSON.parse(json)
  return {
    title: name,
    year: html.match(/<meta property="og:title" content="[^"]*\((\d{4})\)"/)?.[1],
    director: [director].flat().map(person => person?.name).filter(Boolean).join(", "),
    communityRating: aggregateRating?.ratingValue ? `${aggregateRating.ratingValue}` : "",
    description,
    poster: image,
  }
}

/**Poster encoded for SVG embedding, or a blank image if it cannot be safely loaded */
async function artwork(imports, link) {
  if (link) {
    try {
      const image = await get(imports, link, {host: CDN, path: /^\/resized\//, responseType: "arraybuffer"})
      //Only decode raster formats, whatever the server claims the content is
      const {format} = await imports.sharp(image).metadata()
      if (!["jpeg", "png", "webp"].includes(format))
        throw new Error(`Unsupported image format ${format}`)
      const buffer = await imports.sharp(image).resize({width: 96, height: 144}).jpeg().toBuffer()
      return `data:image/jpeg;base64,${buffer.toString("base64")}`
    }
    catch (error) {
      console.debug(`metrics/compute/plugins > letterboxd > skipped poster ${link}: ${error.message}`)
    }
  }
  return imports.imgb64(null)
}
