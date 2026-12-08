// Favicon check on the home page: Google reads the site icon from the home page <link> tags.
import { SOURCES } from '../../sources.js'
import { seoIssue, snippet } from '../snippet.js'

const FAVICON_LINK = 'link[rel~="icon" i], link[rel~="apple-touch-icon" i], link[rel~="apple-touch-icon-precomposed" i]'

function isHomePage(url) {
  if (!url) return false
  try {
    return new URL(url).pathname === '/'
  } catch {
    return false
  }
}

const hrefOf = ($, el) => ($(el).attr('href') ?? '').trim()

// Google fetches the icon file, so a data: URL (often the empty "data:," that stops browsers asking for
// /favicon.ico) gives it nothing to crawl.
const isDataUrl = (href) => /^data:/i.test(href)

export function checkFavicon($, { url } = {}) {
  if (!isHomePage(url)) return []
  const icons = $(FAVICON_LINK)
    .toArray()
    .filter((el) => hrefOf($, el) !== '')
  if (icons.some((el) => !isDataUrl(hrefOf($, el)))) return []
  return [
    seoIssue({
      type: 'missing-favicon',
      severity: 'info',
      source: SOURCES.favicon,
      message: icons.length
        ? 'Home page favicon link is a data: URL, which Google cannot crawl (search results show a generic icon)'
        : 'Home page has no favicon link (Google shows a generic icon in search results without one)',
      context: icons.length ? snippet($, icons[0]) : '<head>'
    })
  ]
}
