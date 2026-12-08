// Social preview checks: Open Graph and the Twitter card.
import { SOURCES } from '../../sources.js'
import { evidence } from '../evidence.js'
import { truncate } from '../snippet.js'
import { metaContent, ogSelector, TWITTER_CARD, twitterSelector } from './signals.js'

const issue = (fields) => ({
  category: 'best-practice',
  severity: 'info',
  source: SOURCES.openGraph,
  ...fields,
  context: truncate(fields.context)
})

const REQUIRED = ['title', 'description', 'image']
const PREVIEW_IMAGES = [
  { tag: 'og:image', attr: 'property', selector: ogSelector('image') },
  { tag: 'twitter:image', attr: 'name', selector: twitterSelector('image') }
]
const HTTP_URL = /^https?:\/\//i

function checkPreviewImages($) {
  return PREVIEW_IMAGES.flatMap(({ tag, attr, selector }) => {
    const value = metaContent($, selector)
    if (!value || HTTP_URL.test(value)) return []
    const el = $(selector)
      .toArray()
      .find((meta) => ($(meta).attr('content') ?? '').trim())
    return [
      issue({
        type: 'preview-image-not-absolute',
        message: `${tag} is not an absolute URL (social and chat previews need a full http:// or https:// URL)`,
        context: `<meta ${attr}="${tag}" content="${value}">`,
        ...(el ? evidence($, el) : {})
      })
    ]
  })
}

// Open Graph and Twitter tags control link previews on social and chat apps. Google Search does not use them, so these are only info.
export function checkSocial($) {
  const issues = []
  const present = (name) => metaContent($, ogSelector(name)) !== null
  const anyOg = $('meta[property^="og:" i], meta[name^="og:" i]').length > 0
  if (!anyOg) {
    issues.push(
      issue({
        type: 'missing-open-graph',
        message: 'No Open Graph tags (links to this page get a plain preview on social and chat apps)',
        context: '<head>'
      })
    )
  } else {
    const missing = REQUIRED.filter((name) => !present(name))
    if (missing.length > 0) {
      issues.push(
        issue({
          type: 'incomplete-open-graph',
          message: `Open Graph is missing ${missing.map((name) => `og:${name}`).join(', ')}`,
          context: `<meta property="og:${missing[0]}" content="...">`
        })
      )
    }
  }
  if (!metaContent($, TWITTER_CARD)) {
    issues.push(
      issue({
        type: 'missing-twitter-card',
        message: 'No twitter:card tag (X and Twitter fall back to Open Graph, but the card type is a guess)',
        context: '<meta name="twitter:card" content="summary_large_image">'
      })
    )
  }
  issues.push(...checkPreviewImages($))
  return issues
}
