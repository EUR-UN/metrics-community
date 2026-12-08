import rss from "rss-parser"

// Treat feed and page content as untrusted; only contact the provider's known hosts.
const requestOptions = {timeout: 10000, maxRedirects: 0, maxContentLength: 2 * 1024 * 1024}

function trustedUrl(value, hosts) {
  try {
    const url = new URL(value)
    if (url.protocol !== "https:" || !hosts.includes(url.hostname) || url.username || url.password || url.port)
      return null
    return url
  }
  catch {
    return null
  }
}

function filmLink(value) {
  const url = trustedUrl(value, ["letterboxd.com"])
  // Diary entries may use /username/film/slug/; fetch the canonical public film page.
  const slug = url?.pathname.match(/^\/(?:[a-z0-9_-]+\/)?film\/([a-z0-9-]+)(?:\/\d+)?\/?$/i)?.[1]
  return slug ? `https://letterboxd.com/film/${slug.toLowerCase()}/` : null
}

async function posterData(axios, value) {
  const url = trustedUrl(value, ["a.ltrbxd.com", "s.ltrbxd.com"])
  if (!url)
    return ""
  try {
    const {data, headers} = await axios.get(url.href, {...requestOptions, responseType: "arraybuffer"})
    const bytes = Buffer.from(data)
    if (bytes.length > requestOptions.maxContentLength)
      return ""
    const type = String(headers?.["content-type"] || "").split(";")[0].trim().toLowerCase()
    const jpeg = bytes.length >= 3 && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
    const png = bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    const webp = bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP"
    if (!((type === "image/jpeg" && jpeg) || (type === "image/png" && png) || (type === "image/webp" && webp)))
      return ""
    return `data:${type};base64,${bytes.toString("base64")}`
  }
  catch {
    return ""
  }
}

export default async function({login, q, imports, data, account}, {enabled = false, extras = false} = {}) {
  try {
    if ((!q.letterboxd) || (!imports.metadata.plugins.letterboxd.enabled(enabled, {extras})))
      return null

    let {user, limit} = imports.metadata.plugins.letterboxd.inputs({data, account, q})
    if (!user) user = login
    if (typeof user !== "string" || !/^[a-z0-9_-]+$/i.test(user))
      throw new Error("Invalid Letterboxd username")
    limit = Math.max(0, Math.min(10, Math.floor(Number(limit) || 0)))
    if (!limit)
      return {user, films: []}

    const source = `https://letterboxd.com/${user}/rss/`
    const parser = new rss({
      customFields: {
        item: [
          ["letterboxd:filmTitle", "filmTitle"],
          ["letterboxd:filmYear", "filmYear"],
          ["letterboxd:memberRating", "memberRating"],
        ],
      },
    })

    console.debug(`metrics/compute/${login}/plugins > letterboxd > fetching RSS from ${source}`)
    const {data: feed} = await imports.axios.get(source, {...requestOptions, responseType: "text"})
    const {items} = await parser.parseString(feed)

    // Collect all film links — from both direct film entries AND list descriptions
    const filmLinks = new Map() // url -> {title, year, rating} partial info

    for (const item of items) {
      // Direct film diary/watch entries
      if (typeof item.guid === "string" && (item.guid.includes("letterboxd-watch-") || item.guid.includes("letterboxd-diary-"))) {
        const url = filmLink(item.link)
        if (url) {
          filmLinks.set(url, {
            title: item.filmTitle || item.title || "",
            year: item.filmYear || "",
            rating: item.memberRating ? parseFloat(item.memberRating) : 0,
          })
        }
      }

      // Parse list descriptions — rss-parser stores CDATA in item.content with real (not escaped) quotes
      if (item.content) {
        const filmPattern = /href="(https?:\/\/letterboxd\.com\/film\/[^"]+)"[^>]*>([^<]+)<\/a>/g
        let match
        while ((match = filmPattern.exec(item.content)) !== null) {
          const url = filmLink(match[1])
          const title = match[2].trim()
          if (url && !filmLinks.has(url))
            filmLinks.set(url, {title, year: "", rating: 0})
        }
      }
    }

    console.debug(`metrics/compute/${login}/plugins > letterboxd > found ${filmLinks.size} films`)

    // Fetch poster image for each film from its Letterboxd page
    const films = []
    for (const [filmUrl, info] of filmLinks) {
      if (films.length >= limit) break
      try {
        console.debug(`metrics/compute/${login}/plugins > letterboxd > fetching poster for ${filmUrl}`)
        const {data: html} = await imports.axios.get(filmUrl, {
          headers: {"User-Agent": "Mozilla/5.0 (compatible; Metrics/3.0)"},
          ...requestOptions,
          responseType: "text",
        })

        // Extract og:image for the movie poster
        const posterMatch = html.match(/<meta property="og:image" content="([^"]+)"/)
        const titleMatch = html.match(/<meta property="og:title" content="([^"]+)"/)
        const yearMatch = html.match(/class="number"[^>]*>(\d{4})</)
        const descMatch = html.match(/<meta property="og:description" content="([^"]+)">/)
        const dirMatch = html.match(/<meta name="twitter:data1" content="([^"]+)">/)
        const avgMatch = html.match(/<meta name="twitter:data2" content="([^"]+)">/)

        const poster = posterMatch ? posterMatch[1] : ""
        const title = titleMatch
          ? titleMatch[1].replace(/ — Letterboxd$/, "").trim()
          : info.title
        const year = yearMatch ? yearMatch[1] : info.year
        const description = descMatch ? descMatch[1].replace(/&quot;/g, '"').replace(/&#39;/g, "'") : ""
        const director = dirMatch ? dirMatch[1] : ""
        let communityRating = avgMatch ? avgMatch[1] : ""
        if (communityRating.includes(" out of ")) {
          communityRating = communityRating.split(" out of ")[0]
        }

        // Convert poster to base64 for SVG embedding
        const artwork = await posterData(imports.axios, poster)

        films.push({
          title,
          year,
          rating: info.rating || 0,
          communityRating,
          director,
          description,
          link: filmUrl,
          poster: artwork,
        })
      }
      catch (err) {
        console.debug(`metrics/compute/${login}/plugins > letterboxd > failed to fetch ${filmUrl}: ${err.message}`)
        // Still add with no poster
        films.push({title: info.title, year: info.year, rating: info.rating, communityRating: "", director: "", description: "", link: filmUrl, poster: ""})
      }
    }

    return {user, films}
  }
  catch (error) {
    throw imports.format.error(error)
  }
}
