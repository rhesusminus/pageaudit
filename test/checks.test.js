import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { mainArea } from '../src/checks/page/content.js'
import { checkFavicon } from '../src/checks/page/favicon.js'
import { checkHeadings } from '../src/checks/page/headings.js'
import { checkHreflang, validHreflang } from '../src/checks/page/hreflang.js'
import { checkHygiene } from '../src/checks/page/hygiene.js'
import { checkImages } from '../src/checks/page/images.js'
import { checkIndexing } from '../src/checks/page/indexing.js'
import { checkMeta } from '../src/checks/page/meta.js'
import { checkSocial } from '../src/checks/page/social.js'
import { checkStructuredData } from '../src/checks/page/structured-data.js'
import { truncate } from '../src/checks/snippet.js'
import { parse } from '../src/parse.js'

const types = (issues) => issues.map((i) => i.type)

test('images: missing alt is an error', () => {
  const issues = checkImages(parse('<img src="a.jpg" width="1" height="1">'))
  assert.deepEqual(types(issues), ['missing-alt'])
  assert.equal(issues[0].severity, 'error')
  assert.match(issues[0].context, /a\.jpg/)
})

test('images: empty alt is info', () => {
  const issues = checkImages(parse('<img src="a.jpg" alt="" width="1" height="1">'))
  assert.deepEqual(types(issues), ['empty-alt'])
  assert.equal(issues[0].severity, 'info')
})

test('images: empty alt as the only content of a link is an error', () => {
  const issues = checkImages(parse('<a href="/"><img src="a.svg" alt="" width="1" height="1"></a>'))
  assert.deepEqual(types(issues), ['empty-alt-in-link'])
  assert.equal(issues[0].severity, 'error')
})

test('images: empty alt next to link text or with aria-label is fine', () => {
  const withText = '<a href="/"><img src="a.svg" alt="" width="1" height="1"> Home</a>'
  const withLabel = '<a href="/" aria-label="Home"><img src="a.svg" alt="" width="1" height="1"></a>'
  assert.deepEqual(types(checkImages(parse(withText))), ['empty-alt'])
  assert.deepEqual(types(checkImages(parse(withLabel))), ['empty-alt'])
})

test('images: generic file names are flagged, descriptive ones are not', () => {
  const generic = (src) => types(checkImages(parse(`<img src="${src}" alt="x" width="1" height="1">`)))
  assert.deepEqual(generic('/a/IMG00023.JPG'), ['generic-filename'])
  assert.deepEqual(generic('/a/image1.jpg'), ['generic-filename'])
  assert.deepEqual(generic('/a/photo.png?v=2'), ['generic-filename'])
  assert.deepEqual(generic('/a/my-new-black-kitten.jpg'), [])
  assert.deepEqual(generic('data:image/gif;base64,R0lGOD'), [])
})

test('images: alt repeating the file name is a warning', () => {
  const issues = checkImages(parse('<img src="/a/puppy.jpg" alt="Puppy.JPG" width="1" height="1">'))
  assert.deepEqual(types(issues), ['alt-is-filename'])
  assert.equal(issues[0].severity, 'warning')
})

test('images: missing src is flagged unless srcset is present', () => {
  assert.deepEqual(types(checkImages(parse('<img alt="x" width="1" height="1">'))), ['missing-src'])
  assert.deepEqual(types(checkImages(parse('<img srcset="a.jpg 1x" alt="x" width="1" height="1">'))), [])
})

test('images: a src or srcset set by script is not missing', () => {
  const issues = (attrs) => types(checkImages(parse(`<img ${attrs} alt="x" width="1" height="1">`)))
  for (const attrs of [
    ':src="a"',
    ':src.prop="a"',
    'v-bind:src="a"',
    'x-bind:src="a"',
    '[src]="a"',
    '[attr.src]="a"'
  ]) {
    assert.deepEqual(issues(attrs), [], attrs)
  }
  assert.deepEqual(issues('ng-src="{{a}}"'), [])
  assert.deepEqual(issues(':srcset="a"'), [])
  assert.deepEqual(issues(':class="a"'), ['missing-src'])
  assert.deepEqual(issues('ng-class="a"'), ['missing-src'])
  // A lazy loading library's data-src is a convention, not a binding.
  assert.deepEqual(issues('data-src="a.jpg"'), ['missing-src'])
})

test('images: an alt set by script is not judged', () => {
  const issues = (attrs) => types(checkImages(parse(`<img src="/a/puppy.jpg" ${attrs} width="1" height="1">`)))
  assert.deepEqual(issues(':alt="title"'), [])
  assert.deepEqual(issues('alt="" :alt="title"'), [])
  assert.deepEqual(issues('alt="puppy" x-bind:alt="title"'), [])
  assert.deepEqual(issues('ng-attr-alt="{{title}}"'), [])
  assert.deepEqual(types(checkImages(parse('<a href="/"><img src="a.svg" :alt="t" width="1" height="1"></a>'))), [])
  const next =
    '<a href="/"><img src="a.svg" alt="" width="1" height="1"><img src="b.svg" :alt="t" width="1" height="1"></a>'
  assert.deepEqual(types(checkImages(parse(next))), ['empty-alt'])
})

test('images: the file name of a src that script replaces is not judged', () => {
  const html = '<img src="/a/image1.jpg" :src="product.image" alt="image1" width="1" height="1">'
  assert.deepEqual(types(checkImages(parse(html))), [])
})

test('images: dimensions set by script are still missing, the image loads before the script runs', () => {
  const issues = checkImages(parse('<img src="a.jpg" alt="ok" :width="w" :height="h">'))
  assert.deepEqual(types(issues), ['missing-dimensions'])
})

test('images: missing dimensions is a warning', () => {
  const issues = checkImages(parse('<img src="a.jpg" alt="ok" width="1">'))
  assert.deepEqual(types(issues), ['missing-dimensions'])
})

test('images: clean image has no issues', () => {
  assert.deepEqual(checkImages(parse('<img src="a.jpg" alt="ok" width="1" height="1">')), [])
})

const goodHead = (title = 'Title', desc = 'A description that is comfortably long enough to pass the short check.') =>
  `<html><head><title>${title}</title><meta name="description" content="${desc}"><link rel="canonical" href="https://example.com/"></head></html>`

test('meta: clean head has no issues', () => {
  assert.deepEqual(checkMeta(parse(goodHead())), [])
})

test('meta: missing everything', () => {
  const issues = checkMeta(parse('<html><head></head></html>'))
  assert.deepEqual(types(issues), ['missing-title', 'missing-description', 'missing-canonical'])
  assert.deepEqual(
    issues.map((i) => i.severity),
    ['error', 'warning', 'warning']
  )
})

test('meta: empty title is an error', () => {
  const issues = checkMeta(parse(goodHead('  ')))
  assert.deepEqual(types(issues), ['empty-title'])
  assert.equal(issues[0].severity, 'error')
})

test('meta: title after a body-only element in head is still found', () => {
  const desc = 'A description that is comfortably long enough to pass the short check.'
  const html = `<html><head><meta charset="utf-8"><div id="x"></div><title>My page</title><meta name="description" content="${desc}"><link rel="canonical" href="https://example.com/"></head><body></body></html>`
  assert.ok(!types(checkMeta(parse(html))).includes('missing-title'))
})

test('meta: a title inside svg is not the page title', () => {
  const html = '<html><head></head><body><svg><title>Icon</title></svg></body></html>'
  assert.ok(types(checkMeta(parse(html))).includes('missing-title'))
})

test('meta: short description is info', () => {
  const issues = checkMeta(parse(goodHead('T', 'Too short')))
  assert.deepEqual(types(issues), ['short-description'])
  assert.equal(issues[0].severity, 'info')
})

test('meta: canonical must be in head, absolute, unique and without fragment', () => {
  const head = (links) =>
    `<html><head><title>T</title><meta name="description" content="${'d'.repeat(80)}">${links}</head><body></body></html>`
  assert.deepEqual(types(checkMeta(parse(head('<link rel="canonical" href="https://a.com/x">')))), [])
  assert.deepEqual(types(checkMeta(parse(head('<link rel="canonical" href="/x">')))), ['relative-canonical'])
  assert.deepEqual(types(checkMeta(parse(head('<link rel="canonical" href="https://a.com/x#y">')))), [
    'canonical-fragment'
  ])
  assert.deepEqual(types(checkMeta(parse(head('<link rel="canonical">')))), ['empty-canonical'])
  assert.deepEqual(
    types(
      checkMeta(
        parse(head('<link rel="canonical" href="https://a.com/x"><link rel="canonical" href="https://a.com/y">'))
      )
    ),
    ['multiple-canonicals']
  )
})

test('meta: identical duplicate canonicals are redundant (info), differing ones conflict (warning)', () => {
  const head = (links) =>
    `<html><head><title>T</title><meta name="description" content="${'d'.repeat(80)}">${links}</head><body></body></html>`
  const same = checkMeta(
    parse(head('<link rel="canonical" href="https://a.com/"><link rel="canonical" href=" https://a.com/ ">'))
  )
  assert.deepEqual(types(same), ['multiple-canonicals'])
  assert.equal(same[0].severity, 'info')
  assert.match(same[0].message, /redundant/i)
  assert.doesNotMatch(same[0].message, /conflicting/i)
  const diff = checkMeta(
    parse(head('<link rel="canonical" href="https://a.com/x"><link rel="canonical" href="https://a.com/y">'))
  )
  assert.equal(diff[0].severity, 'warning')
  assert.match(diff[0].message, /conflicting signals/)
})

test('meta: canonical is found when rel has several tokens or odd case', () => {
  const head = (link) =>
    `<html><head><title>T</title><meta name="description" content="${'d'.repeat(80)}">${link}</head></html>`
  assert.deepEqual(checkMeta(parse(head('<link rel="canonical nofollow" href="https://a.com/x">'))), [])
  assert.deepEqual(checkMeta(parse(head('<link rel="  Canonical " href="https://a.com/x">'))), [])
})

test('meta: an empty description does not hide a later real one, but still counts as a duplicate', () => {
  const d = 'd'.repeat(80)
  const html = `<html><head><title>T</title><meta name="description" content=""><meta name="description" content="${d}"><link rel="canonical" href="https://a.com/"></head></html>`
  assert.deepEqual(types(checkMeta(parse(html))), ['multiple-descriptions'])
})

test('meta: several non-empty descriptions are flagged', () => {
  const d = 'd'.repeat(80)
  const html = `<html><head><title>T</title><meta name="description" content="${d}"><meta name="description" content="${d}x"><link rel="canonical" href="https://a.com/"></head></html>`
  const issues = checkMeta(parse(html))
  assert.deepEqual(types(issues), ['multiple-descriptions'])
  assert.equal(issues[0].severity, 'warning')
})

test('meta: canonical in body is reported as missing from head', () => {
  const html = `<html><head><title>T</title><meta name="description" content="${'d'.repeat(80)}"></head><body><link rel="canonical" href="https://a.com/x"></body></html>`
  const issues = checkMeta(parse(html))
  assert.deepEqual(types(issues), ['missing-canonical'])
  assert.match(issues[0].message, /outside <head>/)
})

test('meta: title boundary at 60', () => {
  assert.deepEqual(checkMeta(parse(goodHead('a'.repeat(60)))), [])
  assert.deepEqual(types(checkMeta(parse(goodHead('a'.repeat(61))))), ['long-title'])
})

test('meta: description boundaries at 70 and 160', () => {
  assert.deepEqual(checkMeta(parse(goodHead('T', 'a'.repeat(160)))), [])
  assert.deepEqual(types(checkMeta(parse(goodHead('T', 'a'.repeat(161))))), ['long-description'])
  assert.deepEqual(checkMeta(parse(goodHead('T', 'a'.repeat(70)))), [])
  assert.deepEqual(types(checkMeta(parse(goodHead('T', 'a'.repeat(69))))), ['short-description'])
})

test('headings: no h1 is a warning', () => {
  const issues = checkHeadings(parse('<p>hi</p>'))
  assert.deepEqual(types(issues), ['missing-h1'])
  assert.equal(issues[0].severity, 'warning')
})

test('headings: multiple h1 is info', () => {
  const issues = checkHeadings(parse('<h1>a</h1><h1>b</h1>'))
  assert.deepEqual(types(issues), ['multiple-h1'])
  assert.equal(issues[0].severity, 'info')
})

test('headings: empty heading is flagged unless it has an image with alt or aria-label', () => {
  assert.deepEqual(types(checkHeadings(parse('<h1> </h1>'))), ['empty-heading'])
  assert.deepEqual(types(checkHeadings(parse('<h1><img src="a.png" alt="Logo"></h1>'))), [])
  assert.deepEqual(types(checkHeadings(parse('<h1 aria-label="Title"></h1>'))), [])
  assert.deepEqual(types(checkHeadings(parse('<h1 aria-labelledby="t"></h1><p id="t">Title</p>'))), [])
})

test('headings: an image names a heading at any depth, but only with alt text', () => {
  assert.deepEqual(types(checkHeadings(parse('<h1><span><b><img src="a.png" alt="Logo"></b></span></h1>'))), [])
  assert.deepEqual(types(checkHeadings(parse('<h1><img src="a.png" alt=" "></h1>'))), ['empty-heading'])
  assert.deepEqual(types(checkHeadings(parse('<h1><img src="a.png"></h1>'))), ['empty-heading'])
})

test('headings: a heading inside another one is judged on its own content', () => {
  const headings = (html) => types(checkHeadings(parse(`<h1>Title</h1>${html}`)))
  assert.deepEqual(headings('<h2><span><h2><span>Inner</span></h2></span></h2>'), [])
  assert.deepEqual(headings('<h2>Outer<span><h2></h2></span></h2>'), ['empty-heading'])
  assert.deepEqual(headings('<h2><span><h2></h2></span></h2>'), ['empty-heading', 'empty-heading'])
})

test('headings: a heading whose text or name is set by script is not empty', () => {
  const headings = (html) => types(checkHeadings(parse(`<h1>Title</h1>${html}`)))
  assert.deepEqual(headings('<h2 v-text="title"></h2>'), [])
  assert.deepEqual(headings('<h2><span x-text="title"></span></h2>'), [])
  assert.deepEqual(headings('<h2 :aria-label="title"></h2>'), [])
  assert.deepEqual(headings('<h2 ng-bind="title"></h2>'), [])
  assert.deepEqual(headings('<h2 data-ng-bind="title"></h2>'), [])
  assert.deepEqual(headings('<h2><img src="a.png" :alt="title"></h2>'), [])
  assert.deepEqual(headings('<h2 :class="c"></h2>'), ['empty-heading'])
  assert.deepEqual(headings('<h2><span aria-hidden="true" v-text="title"></span></h2>'), ['empty-heading'])
})

test('headings: a heading that holds only a style, script or noscript is empty', () => {
  for (const inner of ['<style>.a{}</style>', '<script>x()</script>', '<noscript>Menu</noscript>']) {
    assert.deepEqual(types(checkHeadings(parse(`<h1>x</h1><h2>${inner}</h2>`))), ['empty-heading'], inner)
  }
})

test('headings: multiple-h1 and skipped-level contexts leave out style content', () => {
  const issues = checkHeadings(parse('<h1><style>.a{}</style>One</h1><h1>Two</h1><h3><style>.b{}</style>Three</h3>'))
  assert.equal(issues.find((i) => i.type === 'multiple-h1').context, '<h1>One</h1> <h1>Two</h1>')
  assert.equal(issues.find((i) => i.type === 'skipped-heading-level').context, '<h3>Three</h3>')
})

test('headings: skipped level is a warning', () => {
  assert.deepEqual(types(checkHeadings(parse('<h1>a</h1><h3>b</h3>'))), ['skipped-heading-level'])
})

test('headings: h3 before any h2 is flagged, going back up is fine', () => {
  assert.deepEqual(types(checkHeadings(parse('<h1>a</h1><h2>b</h2><h3>c</h3><h2>d</h2>'))), [])
  assert.deepEqual(types(checkHeadings(parse('<h3>c</h3><h1>a</h1>'))), ['skipped-heading-level'])
})

test('headings: a first <h2> is only a missing h1, not a skipped level', () => {
  assert.deepEqual(types(checkHeadings(parse('<h2>a</h2><h3>b</h3>'))), ['missing-h1'])
  assert.deepEqual(types(checkHeadings(parse('<h2>a</h2><h1>b</h1>'))), [])
})

test('headings: a first <h3> skips <h2>', () => {
  const issues = checkHeadings(parse('<h3>a</h3>'))
  assert.deepEqual(types(issues), ['missing-h1', 'skipped-heading-level'])
  assert.equal(issues[1].message, 'Heading level skipped: <h3> after no heading')
})

const fixture = (name) => parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))
const allTypes = ($) => [...checkImages($), ...checkMeta($), ...checkHeadings($)].map((i) => i.type).sort()

test('fixture good.html: no issues', () => {
  assert.deepEqual(allTypes(fixture('good.html')), [])
})

test('fixture bad-overlong.html: overlong, duplicate and skipped issues', () => {
  assert.deepEqual(allTypes(fixture('bad-overlong.html')), [
    'empty-alt',
    'long-description',
    'long-title',
    'missing-alt',
    'missing-canonical',
    'missing-dimensions',
    'multiple-h1',
    'skipped-heading-level'
  ])
})

test('every issue has severity, category and source', () => {
  for (const name of [
    'bad-overlong.html',
    'bad-missing.html',
    'bad-canonical.html',
    'bad-images.html',
    'bad-empty.html'
  ]) {
    for (const issue of [...checkImages(fixture(name)), ...checkMeta(fixture(name)), ...checkHeadings(fixture(name))]) {
      assert.match(issue.severity, /^(error|warning|info)$/, issue.type)
      assert.match(issue.category, /^(seo|accessibility|performance|best-practice)$/, issue.type)
      assert.match(issue.source, /^https:\/\//, issue.type)
    }
  }
})

test('fixture bad-canonical.html: relative, fragment and multiple canonicals', () => {
  assert.deepEqual(allTypes(fixture('bad-canonical.html')), [
    'canonical-fragment',
    'multiple-canonicals',
    'relative-canonical'
  ])
})

test('fixture bad-images.html: generic name, alt is filename, missing src, empty alt in link', () => {
  assert.deepEqual(allTypes(fixture('bad-images.html')), [
    'alt-is-filename',
    'empty-alt',
    'empty-alt-in-link',
    'generic-filename',
    'missing-src'
  ])
})

test('fixture bad-empty.html: empty title, short description, empty headings', () => {
  assert.deepEqual(allTypes(fixture('bad-empty.html')), [
    'empty-alt',
    'empty-heading',
    'empty-heading',
    'empty-title',
    'short-description'
  ])
})

test('fixture bad-missing.html: missing title, description, canonical and h1', () => {
  assert.deepEqual(allTypes(fixture('bad-missing.html')), [
    'missing-canonical',
    'missing-description',
    'missing-h1',
    'missing-title'
  ])
})

const TEMPLATE_MARKUP = '<template><h4></h4><img src="a.jpg"><template><h6></h6><img src="b.jpg"></template></template>'

test('parse: inert <template> content is dropped, including nested templates', () => {
  const $ = parse(`<body><h1>Title</h1>${TEMPLATE_MARKUP}</body>`)
  assert.equal($('template').length, 0)
  assert.equal($('img').length, 0)
  assert.equal($('h4, h6').length, 0)
})

test('images: images inside <template> are not audited', () => {
  const html = `<img src="ok.jpg" alt="A product" width="1" height="1">${TEMPLATE_MARKUP}`
  assert.deepEqual(checkImages(parse(html)), [])
})

test('headings: headings inside <template> are not audited', () => {
  const html = `<h1>Title</h1><h2>Sub</h2>${TEMPLATE_MARKUP}`
  assert.deepEqual(checkHeadings(parse(html)), [])
})

test('meta: title length ignores whitespace runs from multi-line markup', () => {
  const title = '\n      Gentle Shampoo for all\n      hair types |\n      Example Store Online\n    '
  assert.deepEqual(types(checkMeta(parse(goodHead(title)))), [])
  const long = `\n   ${'word '.repeat(13)}\n   end\n `
  const issues = checkMeta(parse(goodHead(long)))
  assert.deepEqual(types(issues), ['long-title'])
  assert.match(issues[0].message, /Title is 68 chars/)
  assert.equal(issues[0].context, `<title>${'word '.repeat(13)}end</title>`)
})

test('meta: description length and context ignore whitespace runs', () => {
  const words = 'a'.repeat(50)
  const spread = `\n     ${words}\n     ${words}\n     ${words}\n   `
  assert.deepEqual(types(checkMeta(parse(goodHead('T', spread)))), [])
  const short = checkMeta(parse(goodHead('T', '\n    short\n    text\n  ')))
  assert.deepEqual(types(short), ['short-description'])
  assert.match(short[0].message, /only 10 chars/)
  assert.equal(short[0].context, '<meta name="description" content="short text">')
})

test('headings: contexts collapse whitespace', () => {
  const issues = checkHeadings(
    parse('<body><h1>Line one\n   of heading</h1><h1>Two\n  h1</h1><h4>Skipped\n    level</h4></body>')
  )
  assert.equal(issues.find((i) => i.type === 'multiple-h1').context, '<h1>Line one of heading</h1> <h1>Two h1</h1>')
  assert.equal(issues.find((i) => i.type === 'skipped-heading-level').context, '<h4>Skipped level</h4>')
})

test('headings: empty heading context is truncated for large markup', () => {
  const paths = '<path d="M0 0L10 10Z"/>'.repeat(200)
  const issues = checkHeadings(parse(`<h1>Title</h1><h2><svg>${paths}</svg></h2>`))
  const empty = issues.find((i) => i.type === 'empty-heading')
  assert.ok(empty.context.length <= 120)
  assert.ok(empty.context.endsWith('...'))
})

test('meta: long title, description and canonical contexts are truncated', () => {
  const long = 'x'.repeat(500)
  const html = `<html><head><title>${long}</title><meta name="description" content="${long}"><link rel="canonical" href="/${long}"></head></html>`
  const issues = checkMeta(parse(html))
  assert.ok(issues.length > 0)
  for (const issue of issues) assert.ok(issue.context.length <= 120, `${issue.type}: ${issue.context.length}`)
})

test('headings: multiple-h1 and skipped-level contexts are truncated for long text', () => {
  const long = 'x'.repeat(300)
  const issues = checkHeadings(parse(`<h1>${long}</h1><h1>${long}</h1><h4>${long}</h4>`))
  for (const type of ['multiple-h1', 'skipped-heading-level']) {
    const { context } = issues.find((i) => i.type === type)
    assert.equal(context.length, 120)
    assert.ok(context.endsWith('...'))
  }
})

test('snippet: truncate never splits a surrogate pair', () => {
  const text = `${'a'.repeat(116)}😀${'b'.repeat(10)}`
  const cut = truncate(text)
  assert.equal(cut, `${'a'.repeat(116)}😀...`)
  assert.doesNotMatch(cut, /[\ud800-\udbff](?![\udc00-\udfff])/)
})

test('headings: empty heading context collapses markup whitespace', () => {
  const issues = checkHeadings(parse('<h1>x</h1><h2>\n      <span></span>\n    </h2>'))
  assert.equal(issues.find((i) => i.type === 'empty-heading').context, '<h2> <span></span> </h2>')
})

test('meta: title and description lengths count characters, not UTF-16 code units', () => {
  const title = `${'a'.repeat(55)}😀😀😀😀😀`
  assert.deepEqual(types(checkMeta(parse(goodHead(title)))), [])
  const issues = checkMeta(parse(goodHead(`${title}b`)))
  assert.match(issues[0].message, /Title is 61 chars/)
  const short = checkMeta(parse(goodHead('T', '😀'.repeat(10))))
  assert.match(short[0].message, /only 10 chars/)
})

// Social, indexing, structured data and hygiene checks.

const OG =
  '<meta property="og:title" content="t"><meta property="og:description" content="d"><meta property="og:image" content="https://a.test/i.png">'
const TWITTER = '<meta name="twitter:card" content="summary">'

test('social: no Open Graph and no card are two infos', () => {
  const issues = checkSocial(parse('<head></head>'))
  assert.deepEqual(types(issues), ['missing-open-graph', 'missing-twitter-card'])
  assert.ok(issues.every((i) => i.severity === 'info' && i.category === 'best-practice'))
})

test('social: partial Open Graph names the missing tags', () => {
  const issues = checkSocial(parse(`<meta property="og:title" content="t">${TWITTER}`))
  assert.deepEqual(types(issues), ['incomplete-open-graph'])
  assert.match(issues[0].message, /og:description, og:image/)
})

test('social: complete Open Graph and a card are fine', () => {
  assert.deepEqual(checkSocial(parse(OG + TWITTER)), [])
})

test('social: relative, root-relative and protocol-relative preview images are flagged per tag', () => {
  const head = (tags) =>
    `<meta property="og:title" content="t"><meta property="og:description" content="d">${TWITTER}${tags}`
  for (const url of ['og.png', '/img/og.png', '//cdn.a.test/og.png']) {
    const issues = checkSocial(parse(head(`<meta property="og:image" content="${url}">`)))
    assert.deepEqual(types(issues), ['preview-image-not-absolute'], url)
    assert.equal(issues[0].severity, 'info')
    assert.equal(issues[0].category, 'best-practice')
    assert.match(issues[0].message, /og:image/)
    assert.match(issues[0].context, new RegExp(url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
  const both = checkSocial(
    parse(head('<meta property="og:image" content="/og.png"><meta name="twitter:image" content="card.png">'))
  )
  assert.deepEqual(types(both), ['preview-image-not-absolute', 'preview-image-not-absolute'])
  assert.match(both[0].message, /og:image/)
  assert.match(both[1].message, /twitter:image/)
  // Absolute http(s) in any case is accepted, and a missing image does not add a second issue.
  assert.deepEqual(
    checkSocial(
      parse(
        head(
          '<meta property="og:image" content="HTTPS://a.test/og.png"><meta name="twitter:image" content="http://a.test/t.png">'
        )
      )
    ),
    []
  )
  assert.deepEqual(types(checkSocial(parse(head('')))), ['incomplete-open-graph'])
})

test('indexing: noindex is a warning, also from the googlebot tag and "none"', () => {
  for (const html of [
    '<meta name="robots" content="noindex, follow">',
    '<meta name="googlebot" content="NOINDEX">',
    '<meta name="robots" content="none">'
  ]) {
    const issues = checkIndexing(
      parse(`<html lang="en"><head>${html}<meta name="viewport" content="width=device-width"></head>`)
    )
    assert.ok(types(issues).includes('noindex'), html)
    assert.equal(issues.find((i) => i.type === 'noindex').severity, 'warning')
  }
})

test('indexing: nofollow is info, index and follow are not flagged', () => {
  const page = (robots) =>
    parse(`<html lang="en"><head><meta name="robots" content="${robots}"><meta name="viewport" content="x"></head>`)
  assert.deepEqual(types(checkIndexing(page('index, nofollow'))), ['nofollow'])
  assert.deepEqual(checkIndexing(page('index, follow')), [])
})

test('indexing: missing viewport and lang are warnings', () => {
  const issues = checkIndexing(parse('<html><head></head>'))
  assert.deepEqual(types(issues), ['missing-viewport', 'missing-lang'])
  assert.deepEqual(
    issues.map((i) => i.category),
    ['seo', 'accessibility']
  )
  assert.deepEqual(types(checkIndexing(parse('<html lang=" "><head><meta name="viewport" content="x">'))), [
    'missing-lang'
  ])
})

const ld = (json) =>
  parse(`<script type="application/ld+json">${typeof json === 'string' ? json : JSON.stringify(json)}</script>`)
const CONTEXT = { '@context': 'https://schema.org' }

test('structured data: invalid JSON is reported with the parser error', () => {
  const issues = checkStructuredData(ld('{ not json'))
  assert.deepEqual(types(issues), ['invalid-json-ld'])
  assert.match(issues[0].context, /not json/)
})

test('structured data: a block without @context is flagged, @graph and arrays are walked', () => {
  assert.deepEqual(types(checkStructuredData(ld({ '@type': 'Organization' }))), ['json-ld-missing-context'])
  assert.deepEqual(
    checkStructuredData(ld({ ...CONTEXT, '@graph': [{ '@type': 'Organization', url: 'https://a.test/' }] })),
    []
  )
  assert.deepEqual(checkStructuredData(ld([{ ...CONTEXT, '@type': 'Organization' }])), [])
})

test('structured data: relative URLs are flagged in strings, arrays and image objects', () => {
  const org = {
    ...CONTEXT,
    '@type': 'Organization',
    url: '/about',
    logo: { '@type': 'ImageObject', url: 'logo.png' },
    sameAs: ['https://x.test/a', '/b']
  }
  const issues = checkStructuredData(ld(org))
  assert.deepEqual(types(issues), ['json-ld-relative-url', 'json-ld-relative-url', 'json-ld-relative-url'])
  assert.deepEqual(checkStructuredData(ld({ ...CONTEXT, '@type': 'Organization', url: 'https://a.test/' })), [])
})

test('structured data: values nested far deeper than real markup are cut off, not recursed into', () => {
  // Build JSON text directly: JSON.stringify can overflow the runner's stack before the checker runs.
  const depth = 5000
  const arrays = `${'['.repeat(depth)}"/logo.png"${']'.repeat(depth)}`
  const objects = `${'{"url":'.repeat(depth)}"/logo.png"${'}'.repeat(depth)}`
  for (const image of [arrays, objects]) {
    const json = `{"@context":"https://schema.org","@type":"Thing","image":${image}}`
    assert.deepEqual(checkStructuredData(ld(json)), [])
  }
  // Within the limit the relative URL is still found.
  const shallow = checkStructuredData(ld({ ...CONTEXT, '@type': 'Thing', image: [{ url: '/logo.png' }] }))
  assert.deepEqual(types(shallow), ['json-ld-relative-url'])
})

test('structured data: types without a Google rich result are info', () => {
  for (const type of ['HowTo', 'FAQPage', 'ClaimReview']) {
    const issues = checkStructuredData(ld({ ...CONTEXT, '@type': type }))
    assert.deepEqual(types(issues), ['unsupported-schema-type'], type)
    assert.equal(issues[0].severity, 'info')
  }
  assert.deepEqual(checkStructuredData(ld({ ...CONTEXT, '@type': 'Article' })), [])
})

test('structured data: Product needs a name and one of offers, review, aggregateRating', () => {
  const product = (fields) => checkStructuredData(ld({ ...CONTEXT, '@type': 'Product', ...fields }))
  assert.deepEqual(types(product({})), ['missing-schema-property'])
  assert.match(product({ name: 'x' })[0].message, /one of offers, review or aggregateRating/)
  assert.deepEqual(product({ name: 'x', offers: {} }), [])
  assert.deepEqual(product({ name: 'x', aggregateRating: {} }), [])
})

test('structured data: BreadcrumbList needs itemListElement', () => {
  assert.deepEqual(types(checkStructuredData(ld({ ...CONTEXT, '@type': 'BreadcrumbList' }))), [
    'missing-schema-property'
  ])
  assert.deepEqual(checkStructuredData(ld({ ...CONTEXT, '@type': 'BreadcrumbList', itemListElement: [] })), [])
})

const hygiene = (html, page = {}) => checkHygiene(parse(html), { url: 'https://a.test/page', ...page })
const WORDS = 'word '.repeat(30)

test('hygiene: long, underscore and uppercase URLs are infos', () => {
  const url = `https://a.test/Some_Path/${'a'.repeat(100)}`
  assert.deepEqual(types(hygiene(WORDS, { url })), ['long-url', 'url-underscores', 'url-uppercase'])
  assert.deepEqual(hygiene(WORDS, { url: 'https://a.test/some-path/' }), [])
  assert.deepEqual(types(hygiene(WORDS, { url: 'https://a.test/caf%C3%A9%' })), [])
})

test('hygiene: HTML that was cut at 2 MB is a warning', () => {
  const [issue] = hygiene(WORDS, { truncated: true })
  assert.equal(issue.type, 'html-too-large')
  assert.equal(issue.context, 'more than 2097152 bytes')
  assert.match(issue.message, /^HTML is over 2 MB, Googlebot only reads the first 2 MB/)
  assert.deepEqual(hygiene(WORDS, { truncated: false }), [])
})

test('hygiene: http resources on an https page are mixed content, on an http page they are not', () => {
  const html = `<p>${WORDS}</p><img src="http://a.test/a.png"><script src="http://a.test/a.js"></script><link rel="stylesheet" href="http://a.test/a.css"><img src="https://a.test/ok.png"><a href="http://a.test/">link</a>`
  assert.deepEqual(types(hygiene(html)), ['mixed-content', 'mixed-content', 'mixed-content'])
  assert.deepEqual(hygiene(html, { url: 'http://a.test/page' }), [])
})

test('hygiene: an empty app root or a noscript warning with no text is a client-side rendered shell', () => {
  assert.deepEqual(types(hygiene('<body><div id="root"></div><script src="/a.js"></script></body>')), [
    'client-side-rendered'
  ])
  assert.deepEqual(types(hygiene('<body><noscript>You need to enable JavaScript to run this app.</noscript></body>')), [
    'client-side-rendered'
  ])
})

test('hygiene: an app root that holds only a style or script is empty', () => {
  for (const inner of ['<style>.spinner{}</style>', '<script>window.state = {}</script>']) {
    assert.deepEqual(types(hygiene(`<body><div id="root">${inner}</div></body>`)), ['client-side-rendered'], inner)
  }
})

test('hygiene: server rendered pages and short static pages are not shells', () => {
  assert.deepEqual(hygiene(`<body><div id="root"><p>${WORDS}</p></div></body>`), [])
  assert.deepEqual(hygiene('<body><p>Short page.</p></body>'), [])
})

// Review fixes.

const VIEWPORT_LANG = '<html lang="en"><head><meta name="viewport" content="x">'

test('indexing: directives from several robots tags add up', () => {
  const html = `${VIEWPORT_LANG}<meta name="robots" content="index, follow"><meta name="robots" content="noindex">`
  assert.deepEqual(types(checkIndexing(parse(html))), ['noindex'])
})

test('indexing: a noindex after a very long directive list is still found, uncut', () => {
  const content = `index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1, notranslate, unavailable_after: 2027-01-01, noindex`
  assert.deepEqual(types(checkIndexing(parse(`${VIEWPORT_LANG}<meta name="robots" content="${content}">`))), [
    'noindex'
  ])
})

test('indexing: the context shows the tag that holds the directive', () => {
  const html = `${VIEWPORT_LANG}<meta name="robots" content="index,follow"><meta name="googlebot" content="noindex">`
  assert.match(checkIndexing(parse(html))[0].context, /name="googlebot" content="noindex"/)
})

test('social: twitter:card as a property and og tags with name= are accepted', () => {
  const html = `<meta name="og:title" content="t"><meta name="og:description" content="d"><meta property="og:image" content="https://a.test/i.png"><meta property="twitter:card" content="summary">`
  assert.deepEqual(checkSocial(parse(html)), [])
})

test('hygiene: non-ASCII slugs are measured as people see them', () => {
  const url = `https://example.jp/${'ブ'.repeat(20)}`
  assert.deepEqual(hygiene(WORDS, { url: encodeURI(url) }), [])
  const long = hygiene(WORDS, { url: encodeURI(`https://example.jp/${'ブ'.repeat(100)}`) })
  assert.deepEqual(types(long), ['long-url'])
  assert.match(long[0].context, /ブ/)
})

test('hygiene: srcset candidates and <base href> count for mixed content', () => {
  const srcset = `<p>${WORDS}</p><img src="https://a.test/a.png" srcset="https://a.test/a.png 1x, http://a.test/a2.png 2x">`
  assert.deepEqual(types(hygiene(srcset)), ['mixed-content'])
  const base = `<base href="http://a.test/"><p>${WORDS}</p><img src="a.png">`
  assert.deepEqual(types(hygiene(base)), ['mixed-content'])
})

test('hygiene: an empty root next to headings or a form is not a shell', () => {
  assert.deepEqual(hygiene('<body><div id="root"></div><main><h1>Log in</h1><form></form></main></body>'), [])
})

test('hygiene: checkHtml without a page argument runs no URL or size checks', async () => {
  const { checkHtml } = await import('../src/checks/page/index.js')
  const issues = checkHtml(
    parse(`<html lang="en"><head><meta name="viewport" content="x"></head><body>${WORDS}</body>`)
  )
  assert.ok(!types(issues).some((type) => /url|too-large|mixed/.test(type)))
})

test('structured data: @context on a @graph member, arrays and @type arrays', () => {
  assert.deepEqual(checkStructuredData(ld({ '@graph': [{ ...CONTEXT, '@type': 'Organization' }] })), [])
  const mixed = [{ ...CONTEXT, '@type': 'Organization' }, { '@type': 'Person' }]
  assert.deepEqual(types(checkStructuredData(ld(mixed))), ['json-ld-missing-context'])
  const product = { ...CONTEXT, '@type': ['Product', 'Thing'] }
  assert.deepEqual(types(checkStructuredData(ld(product))), ['missing-schema-property'])
})

test('structured data: protocol-relative URLs are fine and a null @type is ignored', () => {
  assert.deepEqual(checkStructuredData(ld({ ...CONTEXT, '@type': 'Organization', logo: '//cdn.a.test/l.png' })), [])
  assert.deepEqual(checkStructuredData(ld({ ...CONTEXT, '@type': null, url: '/x' })), [])
})

// Second review fixes.

test('facts: robots joins every robots and googlebot tag', async () => {
  const { extractFacts } = await import('../src/checks/page/index.js')
  const html =
    '<meta name="robots" content="index"><meta name="robots" content="noindex"><meta name="googlebot" content="nofollow">'
  assert.equal(extractFacts(parse(html), 'https://a.test/').robots, 'index, noindex, nofollow')
})

test('social: an empty tag in front of a filled one does not hide it', () => {
  const html = `<meta property="og:title" content=""><meta name="og:title" content="t"><meta property="og:description" content="d"><meta property="og:image" content="https://a.test/i.png"><meta property="twitter:card" content=""><meta name="twitter:card" content="summary">`
  assert.deepEqual(checkSocial(parse(html)), [])
})

test('hygiene: a broken percent escape does not leave letters behind', () => {
  assert.deepEqual(
    hygiene(WORDS, { url: 'https://a.test/a%4Gb' }).map((i) => i.type),
    ['url-uppercase']
  )
})

test('hygiene: http on localhost is not mixed content', () => {
  const html = `<p>${WORDS}</p><script src="http://localhost:3000/dev.js"></script><img src="http://127.0.0.1/a.png"><img src="http://app.localhost/a.png">`
  assert.deepEqual(hygiene(html), [])
})

test('hygiene: a static header with an empty mount point is a shell, a main area is not', () => {
  assert.deepEqual(types(hygiene('<body><header><h1>Brand</h1></header><div id="root"></div></body>')), [
    'client-side-rendered'
  ])
  const shell = hygiene('<body><main id="app"></main><script src="/app.js"></script></body>')
  assert.deepEqual(types(shell), ['client-side-rendered'])
  assert.match(shell[0].context, /<main id="app"><\/main>/)
})

test('hygiene: a noscript message on a page with visible text and no app root is not a shell', () => {
  assert.deepEqual(
    hygiene('<body><p>Hello there</p><noscript>This site requires JavaScript for comments</noscript></body>'),
    []
  )
})

test('structured data: relative URLs are found in nested objects', () => {
  const article = { ...CONTEXT, '@type': 'Article', publisher: { '@type': 'Organization', logo: '/logo.png' } }
  assert.deepEqual(types(checkStructuredData(ld(article))), ['json-ld-relative-url'])
  const product = { ...CONTEXT, '@type': 'Product', name: 'x', offers: { '@type': 'Offer', url: '/buy' } }
  assert.deepEqual(types(checkStructuredData(ld(product))), ['json-ld-relative-url'])
  const graph = { ...CONTEXT, '@graph': [{ '@type': 'Organization', url: '/a' }] }
  assert.equal(checkStructuredData(ld(graph)).length, 1)
})

// Third review fixes.

test('structured data: URL properties holding objects are walked on, breadcrumb items too', () => {
  const list = {
    ...CONTEXT,
    '@type': 'ItemList',
    itemListElement: [{ '@type': 'ListItem', item: { '@type': 'Product', name: 'x', image: '/i.png' } }]
  }
  assert.deepEqual(types(checkStructuredData(ld(list))), ['json-ld-relative-url'])
  const image = {
    ...CONTEXT,
    '@type': 'Article',
    image: { '@type': 'ImageObject', url: 'https://a.test/i.png', contentUrl: '/c.png' }
  }
  assert.deepEqual(types(checkStructuredData(ld(image))), ['json-ld-relative-url'])
  const crumbs = (item) => ({
    ...CONTEXT,
    '@type': 'BreadcrumbList',
    itemListElement: [{ '@type': 'ListItem', position: 1, item }]
  })
  assert.deepEqual(types(checkStructuredData(ld(crumbs('/home')))), ['json-ld-relative-url'])
  assert.deepEqual(checkStructuredData(ld(crumbs({ '@id': 'https://a.test/home', name: 'Home' }))), [])
})

test('facts: robots keeps every directive once and does not cut a late noindex', async () => {
  const { extractFacts } = await import('../src/checks/page/index.js')
  const html =
    '<meta name="robots" content="max-image-preview:large, max-snippet:-1, max-video-preview:-1, notranslate, noimageindex, unavailable_after: 2027-01-01"><meta name="googlebot" content="NoIndex, notranslate">'
  assert.match(extractFacts(parse(html), 'https://a.test/').robots, /notranslate.*noindex$/)
  assert.equal(extractFacts(parse(html), 'https://a.test/').robots.match(/notranslate/g).length, 1)
})

test('facts: an empty viewport tag in front of a filled one gives the filled one', async () => {
  const { extractFacts } = await import('../src/checks/page/index.js')
  const html = '<meta name="viewport" content=""><meta name="viewport" content="width=device-width">'
  assert.equal(extractFacts(parse(html), 'https://a.test/').viewport, 'width=device-width')
})

test('hygiene: an empty root next to a main area is not a shell, a header search form does not make it one', () => {
  assert.deepEqual(hygiene('<body><div id="root"></div><main><p>Short page.</p></main></body>'), [])
  const search = '<body><header><form action="/s"><input name="q"></form></header><div id="root"></div></body>'
  assert.deepEqual(types(hygiene(search)), ['client-side-rendered'])
})

test('hygiene: a prerendered app root with the default noscript message is not a shell', () => {
  const html =
    '<body><div id="app"><p>Hello world</p></div><noscript>You need to enable JavaScript to run this app.</noscript></body>'
  assert.deepEqual(hygiene(html), [])
})

test('evidence: length issues carry the measured and expected value', () => {
  const [title] = checkMeta(parse(`<head><title>${'a'.repeat(72)}</title></head>`)).filter(
    (i) => i.type === 'long-title'
  )
  assert.equal(title.actual, 72)
  assert.equal(title.expected, 'at most 60 characters')
  assert.equal(title.selector, 'html > head > title')
  const [description] = checkMeta(parse('<head><meta name="description" content="Too short"></head>')).filter(
    (i) => i.type === 'short-description'
  )
  assert.equal(description.actual, 9)
  assert.equal(description.selector, 'html > head > meta')
})

test('evidence: selectors prefer the nearest id and count same-tag siblings', () => {
  const issues = checkHeadings(parse('<div id="intro"><h1>A</h1><h3>B</h3><h3></h3></div>'))
  assert.deepEqual(
    issues.map((i) => i.selector),
    ['#intro > h3:nth-of-type(1)', '#intro > h3:nth-of-type(2)']
  )
})

const factsOf = async (html, url = 'https://a.test/page') => {
  const { extractFacts } = await import('../src/checks/page/index.js')
  return extractFacts(parse(html), url)
}

test('facts: mainText is the main area without scripts, and words of neighbouring blocks stay apart', async () => {
  const html =
    '<body><nav>Menu Home</nav><main><h1>Title</h1><p>First</p><p>Second</p><script>x()</script></main><footer>Legal</footer></body>'
  assert.equal((await factsOf(html)).mainText, 'Title First Second')
})

test('facts: h1s leave out style and script content', async () => {
  const html = '<h1><style>.h{color:red}</style>Title</h1><h1><script>x()</script></h1><h1><b>Sh</b>op</h1>'
  assert.deepEqual((await factsOf(html)).h1s, ['Title', 'Shop'])
})

test('facts: mainText without a main area skips navigation, header, footer and aside', async () => {
  const html =
    '<body><header>Brand</header><nav>Menu</nav><div>Body text</div><aside>Ad</aside><footer>Legal</footer></body>'
  assert.equal((await factsOf(html)).mainText, 'Body text')
  assert.equal((await factsOf('<body></body>')).mainText, null)
})

test('mainArea: <main> before <article>, an empty one passed over, else the body', () => {
  const areaOf = (html) => {
    const $ = parse(html)
    const { root, area } = mainArea($)
    return [area, $(root).prop('tagName').toLowerCase()]
  }
  assert.deepEqual(areaOf('<body><article>A</article><div role="main">M</div></body>'), ['main', 'div'])
  assert.deepEqual(areaOf('<body><main id="app"> </main><article>A</article></body>'), ['article', 'article'])
  assert.deepEqual(areaOf('<body><main></main><p>Text</p></body>'), ['body', 'body'])
})

test('facts: mainText is cut to a size a model can take in', async () => {
  const { mainText } = await factsOf(`<body><p>${'word '.repeat(1000)}</p></body>`)
  assert.equal(Array.from(mainText).length, 1500)
  assert.ok(mainText.endsWith('...'))
})

test('facts: every heading carries the first words under it, up to the next heading', async () => {
  const html =
    '<body><h1>Top</h1><p>Intro text.</p><div><h2>Sub</h2><p>Sub text</p><p>more</p></div><h2>Empty</h2></body>'
  const { headings } = await factsOf(html)
  assert.deepEqual(
    headings.map((h) => [h.text, h.excerpt]),
    [
      ['Top', 'Intro text.'],
      ['Sub', 'Sub text more'],
      ['Empty', null]
    ]
  )
})

test('facts: heading excerpts are capped', async () => {
  const { headings } = await factsOf(`<body><h1>Top</h1><p>${'abc '.repeat(500)}</p></body>`)
  assert.equal(Array.from(headings[0].excerpt).length, 200)
})

// An emoji is two UTF-16 units but one character, so text can look full by its length while it still fits.
test('facts: a heading excerpt full of emoji still says the text goes on', async () => {
  const text = `${'a'.repeat(190)}${'😀'.repeat(10)}${' '.repeat(300)}`
  const { headings } = await factsOf(`<body><h1>Top</h1><p>${text}</p><p>more words here</p></body>`)
  assert.equal(Array.from(headings[0].excerpt).length, 200)
  assert.ok(headings[0].excerpt.endsWith('...'))
})

test('facts: an h1 is kept up to a length no real heading reaches', async () => {
  const { h1s } = await factsOf(`<body><h1>Short</h1><h1>${'word '.repeat(500)}</h1></body>`)
  assert.equal(h1s[0], 'Short')
  assert.equal(Array.from(h1s[1]).length, 1000)
  assert.ok(h1s[1].endsWith('...'))
})

test('facts: linkSamples list page links with absolute address, text and classification', async () => {
  const html = `<body><a href="/about">About us</a><a href="https://other.test/x" rel="nofollow">Other</a>
    <a href="#top">Top</a><a href="mailto:a@b.c">Mail</a><a href="/logo"><img src="l.png" alt="Home logo"></a></body>`
  const { links, linkSamples } = await factsOf(html)
  assert.deepEqual(links, { internal: 2, external: 1, nofollow: 1 })
  assert.deepEqual(linkSamples, [
    { href: 'https://a.test/about', text: 'About us', internal: true, nofollow: false },
    { href: 'https://other.test/x', text: 'Other', internal: false, nofollow: true },
    { href: 'https://a.test/logo', text: 'Home logo', internal: true, nofollow: false }
  ])
})

test('facts: linkSamples stop at 25 but the counts include every link', async () => {
  const html = `<body>${Array.from({ length: 40 }, (_, i) => `<a href="/p${i}">p${i}</a>`).join('')}</body>`
  const { links, linkSamples } = await factsOf(html)
  assert.equal(links.internal, 40)
  assert.equal(linkSamples.length, 25)
})

test('facts: imageSamples give the address, alt and the words around the image', async () => {
  const html = `<body><figure><img src="/a.jpg" alt="  A  cat "><figcaption><style>.c{}</style>Our cat Tom</figcaption></figure>
    <p>Fresh bread <img src="b.png"> every day</p><img src="data:image/gif;base64,${'A'.repeat(200)}" alt=""></body>`
  const { imageSamples } = await factsOf(html)
  assert.deepEqual(imageSamples[0], { src: 'https://a.test/a.jpg', alt: 'A cat', context: 'Our cat Tom' })
  assert.deepEqual(imageSamples[1], { src: 'https://a.test/b.png', alt: null, context: 'Fresh bread every day' })
  assert.equal(imageSamples[2].src.length, 60)
  assert.equal(imageSamples[2].alt, '')
})

const issuesOf = async (html, url = 'https://a.test/') => {
  const { auditPage } = await import('../src/runner.js')
  const fetchPage = async () => ({ finalUrl: url, status: 200, redirects: [], html, robotsHeader: null })
  return (await auditPage(url, { fetchPage })).issues
}

test('evidence: a script element has a selector and its own id', async () => {
  const html = '<head><script src="http://a.com/1.js"></script><script src="http://a.com/2.js"></script></head>'
  const mixed = (await issuesOf(html)).filter((i) => i.type === 'mixed-content')
  assert.deepEqual(
    mixed.map((i) => i.selector),
    ['html > head > script:nth-of-type(1)', 'html > head > script:nth-of-type(2)']
  )
  assert.notEqual(mixed[0].id, mixed[1].id)
})

test('evidence: an id that is used twice is not a selector, and identical issues get distinct ids', async () => {
  const html =
    '<img id="logo" src="a.png" width="1" height="1"><div><img id="logo" src="a.png" width="1" height="1"></div>'
  const alts = (await issuesOf(html)).filter((i) => i.type === 'missing-alt')
  assert.deepEqual(
    alts.map((i) => i.selector),
    ['html > body > img', 'html > body > div > img']
  )
  assert.notEqual(alts[0].id, alts[1].id)
})

test('evidence: a unique id is the whole selector, and odd ids are not used', async () => {
  const html = '<div id="box"><img src="a.png"></div><div id="1a:b"><img src="b.png"></div>'
  const alts = (await issuesOf(html)).filter((i) => i.type === 'missing-alt')
  assert.deepEqual(
    alts.map((i) => i.selector),
    ['#box > img', 'html > body > div:nth-of-type(2) > img']
  )
})

test('evidence: identical issues on one page keep distinct ids across runs', async () => {
  const html = '<img src="a.png"><img src="a.png">'
  const ids = async () => (await issuesOf(html)).map((i) => i.id)
  assert.equal(new Set(await ids()).size, (await ids()).length)
  assert.deepEqual(await ids(), await ids())
})

test('evidence: parentHtml is short and left out for the page frame', async () => {
  const html = `<div>${'<p>word</p>'.repeat(100)}<img src="a.png"></div><img src="b.png">`
  const [inDiv, inBody] = (await issuesOf(html)).filter((i) => i.type === 'missing-alt')
  assert.ok(Array.from(inDiv.parentHtml).length <= 200)
  assert.equal('parentHtml' in inBody, false)
  const lang = (await issuesOf('<p>x</p>')).find((i) => i.type === 'missing-lang')
  assert.equal(lang.html, '<html>')
})

test('evidence: a page with thousands of identical siblings is still audited quickly', async () => {
  const html = `<div>${'<img src="a.png">'.repeat(5000)}</div>`
  const started = performance.now()
  const issues = await issuesOf(html)
  assert.ok(issues.length >= 10_000)
  assert.ok(performance.now() - started < 5000)
})

test('evidence: the merged noindex of meta tag and header keeps the element evidence', async () => {
  const { auditPage } = await import('../src/runner.js')
  const html = '<head><meta name="robots" content="noindex"></head>'
  const fetchPage = async () => ({
    finalUrl: 'https://a.test/',
    status: 200,
    redirects: [],
    html,
    robotsHeader: 'noindex'
  })
  const noindex = (await auditPage('https://a.test/', { fetchPage })).issues.filter((i) => i.type === 'noindex')
  assert.equal(noindex.length, 1)
  assert.match(noindex[0].context, /X-Robots-Tag.*and.*meta/)
  assert.equal(noindex[0].selector, 'html > head > meta')
})

test('facts: an image link with whitespace around the image still gets the alt as its text', async () => {
  const { linkSamples } = await factsOf('<body><a href="/x">\n  <img src="a.png" alt="Home">\n</a></body>')
  assert.equal(linkSamples[0].text, 'Home')
})

test('facts: imageSamples have no src for an empty one and shorten upper-case data URIs', async () => {
  const { imageSamples } = await factsOf(
    `<body><img src=""><img src="DATA:image/gif;base64,${'A'.repeat(100)}"></body>`
  )
  assert.equal(imageSamples[0].src, null)
  assert.equal(imageSamples[1].src.length, 60)
})

test('facts: imageSamples read the words next to the image, also in a huge wrapper, and in a link', async () => {
  const wrapper = `<div><p>Far away intro</p>${'<span>filler </span>'.repeat(200)}<b>Lovely</b> <img src="a.png"> <i>view</i></div>`
  const { imageSamples } = await factsOf(`<body>${wrapper}<p><a href="/"><img src="b.png"></a> Back home</p></body>`)
  assert.match(imageSamples[0].context, /^(filler )+Lovely view$/)
  assert.ok(Array.from(imageSamples[0].context).length <= 150)
  assert.equal(imageSamples[1].context, 'Back home')
})

test('facts: an empty main area falls back to the body text', async () => {
  assert.equal((await factsOf('<body><main id="app"></main><p>Real text</p></body>')).mainText, 'Real text')
})

const PAGE_URL = 'https://a.test/en'
const alternates = (links) =>
  checkHreflang(
    parse(
      `<head>${links.map(([lang, href]) => `<link rel="alternate" hreflang="${lang}" href="${href}">`).join('')}</head>`
    ),
    { url: PAGE_URL }
  )

test('hreflang: valid language, script and region codes are accepted', () => {
  for (const code of [
    'fi',
    'FI',
    'fi-FI',
    'FI-fi',
    'en',
    'EN-gb',
    'sv-FI',
    'zh-Hant-TW',
    'fil',
    'es-419',
    'x-default'
  ]) {
    assert.ok(validHreflang(code), code)
  }
})

test('hreflang: unknown codes, three-letter forms of two-letter ones, reserved regions and wrong separators are rejected', () => {
  for (const code of ['', 'xx', 'fin', 'eng', 'fi_FI', 'fi-FIN', 'en-UK', 'en-EU', 'en-XX', 'zh-Abcd', 'en-GB-x']) {
    assert.ok(!validHreflang(code), code)
  }
})

test('hreflang: a complete, valid set has no issues', () => {
  const links = [
    ['en', PAGE_URL],
    ['fi', 'https://a.test/fi'],
    ['x-default', PAGE_URL]
  ]
  assert.deepEqual(alternates(links), [])
})

test('hreflang: pages without alternates are not asked to have any', () => {
  assert.deepEqual(checkHreflang(parse('<head><title>T</title></head>'), { url: PAGE_URL }), [])
})

test('hreflang: invalid codes and relative or empty URLs are warnings with evidence', () => {
  const issues = alternates([
    ['en', PAGE_URL],
    ['x-default', PAGE_URL],
    ['en-UK', 'https://a.test/gb'],
    ['fi', '/fi'],
    ['sv', '']
  ])
  assert.deepEqual(types(issues), ['invalid-hreflang', 'relative-hreflang', 'relative-hreflang'])
  assert.ok(issues.every((issue) => issue.severity === 'warning' && issue.selector && issue.html))
  assert.equal(issues[0].actual, 'en-UK')
  assert.equal(issues[2].message, 'Hreflang link has no href')
})

test('hreflang: a repeated language is info with one URL and a warning with two', () => {
  const same = alternates([
    ['en', PAGE_URL],
    ['EN', PAGE_URL],
    ['x-default', PAGE_URL]
  ])
  assert.deepEqual(
    same.map((i) => [i.type, i.severity]),
    [['duplicate-hreflang', 'info']]
  )
  const resolved = alternates([
    ['en', PAGE_URL],
    ['fr', '/fr/'],
    ['fr', 'https://a.test/fr/'],
    ['x-default', PAGE_URL]
  ])
  assert.deepEqual(
    resolved.filter((i) => i.type === 'duplicate-hreflang').map((i) => i.severity),
    ['info']
  )
  const conflicting = alternates([
    ['en', PAGE_URL],
    ['en', 'https://a.test/other'],
    ['x-default', PAGE_URL]
  ])
  assert.deepEqual(
    conflicting.map((i) => [i.type, i.severity]),
    [['duplicate-hreflang', 'warning']]
  )
})

test('hreflang: the page must list itself, directly, relatively or through its canonical', () => {
  const others = [
    ['fi', 'https://a.test/fi'],
    ['x-default', 'https://a.test/fi']
  ]
  assert.deepEqual(types(alternates(others)), ['missing-self-hreflang'])
  assert.deepEqual(types(alternates([...others, ['en', '/en/']])), ['relative-hreflang'])
  const canonical = parse(
    '<head><link rel="canonical" href="https://a.test/home"><link rel="alternate" hreflang="en" href="https://a.test/home">' +
      '<link rel="alternate" hreflang="x-default" href="https://a.test/home"></head>'
  )
  assert.deepEqual(checkHreflang(canonical, { url: 'https://a.test/home?utm=1' }), [])
})

test('hreflang: a missing x-default is info only', () => {
  const issues = alternates([['en', PAGE_URL]])
  assert.deepEqual(
    issues.map((i) => [i.type, i.severity]),
    [['missing-x-default', 'info']]
  )
})

test('fixture bad-hreflang.html: invalid code, relative URL, conflicting duplicate, no self link, no x-default', () => {
  const $ = fixture('bad-hreflang.html')
  assert.deepEqual(types(checkHreflang($, { url: 'https://fixtures.test/bad-hreflang.html' })).sort(), [
    'duplicate-hreflang',
    'invalid-hreflang',
    'missing-self-hreflang',
    'missing-x-default',
    'relative-hreflang'
  ])
  assert.deepEqual(checkHreflang(fixture('hreflang.html'), { url: 'https://fixtures.test/hreflang.html' }), [])
})

test('favicon: home page without an icon link is info, each accepted rel form passes', () => {
  const home = { url: 'https://a.test/' }
  const missing = checkFavicon(parse('<head><title>Home</title></head>'), home)
  assert.deepEqual(types(missing), ['missing-favicon'])
  assert.equal(missing[0].severity, 'info')
  assert.equal(missing[0].category, 'seo')
  assert.match(missing[0].source, /favicon-in-search/)
  for (const rel of ['icon', 'shortcut icon', 'SHORTCUT ICON', 'apple-touch-icon', 'apple-touch-icon-precomposed']) {
    assert.deepEqual(checkFavicon(parse(`<head><link rel="${rel}" href="/favicon.ico"></head>`), home), [], rel)
  }
})

test('favicon: a data: URL icon gives Google nothing to crawl, a real icon next to it passes', () => {
  const home = { url: 'https://a.test/' }
  for (const href of ['data:,', 'DATA:image/png;base64,iVBORw0KGgo=']) {
    const issues = checkFavicon(parse(`<head><link rel=icon href="${href}"></head>`), home)
    assert.deepEqual(types(issues), ['missing-favicon'], href)
    assert.match(issues[0].message, /data: URL/)
    assert.match(issues[0].context, /<link rel="icon"/)
  }
  assert.deepEqual(
    checkFavicon(parse('<head><link rel=icon href="data:,"><link rel=apple-touch-icon href="/t.png"></head>'), home),
    []
  )
})

test('favicon: subpages and missing URLs are skipped, empty href still counts as missing', () => {
  assert.deepEqual(checkFavicon(parse('<head></head>'), { url: 'https://a.test/about' }), [])
  assert.deepEqual(checkFavicon(parse('<head></head>')), [])
  assert.deepEqual(types(checkFavicon(parse('<head><link rel="icon" href=""></head>'), { url: 'https://a.test/' })), [
    'missing-favicon'
  ])
  assert.deepEqual(
    types(checkFavicon(parse('<head><link rel="icon" href="   "></head>'), { url: 'https://a.test/' })),
    ['missing-favicon']
  )
  assert.deepEqual(types(checkFavicon(parse('<head><link rel="icon"></head>'), { url: 'https://a.test/' })), [
    'missing-favicon'
  ])
  assert.deepEqual(
    types(checkFavicon(parse('<head><link rel="mask-icon" href="/pin.svg"></head>'), { url: 'https://a.test/' })),
    ['missing-favicon']
  )
})
