// checkImages(): alt text, src, file names and dimensions of images.
import { SOURCES } from '../../sources.js'
import { withEvidence } from '../evidence.js'
import { perElement } from '../per-element.js'
import { snippet } from '../snippet.js'
import { accessibleName, hasOwnName, namedByScript, visibleImagesIn } from './accname.js'
import { isBound } from './bindings.js'

const GENERIC_NAME = /^(img|image|pic|picture|photo|dsc|dscn|untitled|screenshot)[-_ ]?\d*$/i

function fileName(src) {
  if (!src || src.startsWith('data:')) return ''
  const last = src.split(/[?#]/)[0].split('/').pop() ?? ''
  try {
    return decodeURIComponent(last)
  } catch {
    return last
  }
}

// The first visible image of a link/button that nothing names, not even an image alt, or undefined. Kept per link:
// every image in it asks.
const unnamedLinkImage = perElement(($, link) => {
  if (accessibleName($, link, { images: false }) || namedByScript($, link, { images: false })) return undefined
  const { first, allEmptyAlt } = visibleImagesIn(link)
  return allEmptyAlt ? first : undefined
})

// True when the image is the only content of a link/button, so an empty alt leaves it with no accessible name.
function isOnlyLinkContent($, el) {
  const link = $(el).parent().closest('a, button, [role="button" i]').get(0)
  return link !== undefined && unnamedLinkImage($, link) === el
}

// An explicit control role overrides the presentational meaning of alt="", so the alt is not a decorative marker here.
function isUnnamedControl($, el) {
  const img = $(el)
  return img.is('[role="button" i], [role="link" i]') && img.attr('aria-hidden') !== 'true' && !hasOwnName($, el)
}

function checkAlt($, el, alt) {
  if (alt === undefined) {
    return [
      {
        type: 'missing-alt',
        severity: 'error',
        category: 'accessibility',
        source: SOURCES.decorativeImages,
        message: 'Image missing alt attribute'
      }
    ]
  }
  if (alt.trim() !== '') return []
  if (isUnnamedControl($, el)) {
    return [
      {
        type: 'empty-alt-in-link',
        severity: 'error',
        category: 'accessibility',
        source: SOURCES.decorativeImages,
        message: 'Image is itself a button or link but has empty alt and no other name'
      }
    ]
  }
  if (isOnlyLinkContent($, el)) {
    return [
      {
        type: 'empty-alt-in-link',
        severity: 'error',
        category: 'accessibility',
        source: SOURCES.decorativeImages,
        message: 'Image is the only content of a link/button but has empty alt'
      }
    ]
  }
  return [
    {
      type: 'empty-alt',
      severity: 'info',
      category: 'accessibility',
      source: SOURCES.decorativeImages,
      message: 'Image has empty alt (correct if decorative, review)'
    }
  ]
}

// A src set by script is found by Google, which renders the page.
function checkSrc(img, src) {
  const el = img.get(0)
  if (src || img.attr('srcset') || isBound(el, 'src') || isBound(el, 'srcset')) return []
  return [
    {
      type: 'missing-src',
      severity: 'warning',
      category: 'seo',
      source: SOURCES.googleImages,
      message: 'Image has no src or srcset (Google finds images via src)'
    }
  ]
}

function checkFileName(src, alt) {
  const name = fileName(src)
  if (!name) return []
  const issues = []
  const stem = name.replace(/\.[a-z0-9]+$/i, '')
  if (GENERIC_NAME.test(stem)) {
    issues.push({
      type: 'generic-filename',
      severity: 'info',
      category: 'seo',
      source: SOURCES.googleImages,
      message: `Generic image file name "${name}" (use a short descriptive name)`
    })
  }
  const altText = (alt ?? '').trim().toLowerCase()
  if (altText && (altText === name.toLowerCase() || altText === stem.toLowerCase())) {
    issues.push({
      type: 'alt-is-filename',
      severity: 'warning',
      category: 'accessibility',
      source: SOURCES.googleImages,
      message: 'Alt text repeats the file name instead of describing the image'
    })
  }
  return issues
}

function checkDimensions(img) {
  if (img.attr('width') !== undefined && img.attr('height') !== undefined) return []
  return [
    {
      type: 'missing-dimensions',
      severity: 'warning',
      category: 'performance',
      source: SOURCES.cls,
      message: 'Image missing width/height (causes layout shift)'
    }
  ]
}

export function checkImages($) {
  const issues = []
  $('img').each((_, el) => {
    const img = $(el)
    // A src or alt set by script replaces the one in the HTML, so neither can be judged.
    const boundAlt = isBound(el, 'alt')
    const alt = boundAlt ? undefined : img.attr('alt')
    const src = isBound(el, 'src') ? '' : (img.attr('src') ?? '').trim()
    const found = [
      ...(boundAlt ? [] : checkAlt($, el, alt)),
      ...checkSrc(img, src),
      ...checkFileName(src, alt),
      ...checkDimensions(img)
    ]
    if (!found.length) return
    const context = snippet($, el)
    issues.push(
      ...withEvidence(
        $,
        el,
        found.map((issue) => ({ context, ...issue }))
      )
    )
  })
  return issues
}
