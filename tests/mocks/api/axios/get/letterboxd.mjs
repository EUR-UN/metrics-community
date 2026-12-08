/**Mocked data */
export default function({faker, url}) {
  //Feed
  if (/^https:..letterboxd.com.[\w-]+.rss.$/.test(url)) {
    console.debug(`metrics/compute/mocks > mocking letterboxd api result > ${url}`)
    const items = new Array(10).fill(null).map((_, i) => `
      <item>
        <title>${faker.lorem.words()}</title>
        <link>https://letterboxd.com/${faker.string.alpha(8)}/film/${faker.lorem.slug()}-${i}/</link>
        <guid isPermaLink="false">letterboxd-watch-${i}</guid>
      </item>`)
    return ({status: 200, headers: {}, data: `<rss version="2.0"><channel><title>Letterboxd</title>${items.join("")}</channel></rss>`})
  }
  //Film page
  if (/^https:..letterboxd.com.film./.test(url)) {
    console.debug(`metrics/compute/mocks > mocking letterboxd api result > ${url}`)
    const data = {
      name: faker.lorem.words(),
      image: "https://a.ltrbxd.com/resized/film-poster/mocked.jpg",
      description: faker.lorem.sentences(),
      director: [{name: faker.person.fullName()}],
      aggregateRating: {ratingValue: faker.number.float({min: 0, max: 5, precision: 0.01})},
    }
    return ({status: 200, headers: {}, data: `<meta property="og:title" content="${data.name} (2020)"><script type="application/ld+json">${JSON.stringify(data)}</script>`})
  }
  //Poster
  if (/^https:..a.ltrbxd.com./.test(url)) {
    console.debug(`metrics/compute/mocks > mocking letterboxd api result > ${url}`)
    return ({status: 200, headers: {}, data: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mOcOnfpfwAGfgLYttYINwAAAABJRU5ErkJggg==", "base64")})
  }
}
