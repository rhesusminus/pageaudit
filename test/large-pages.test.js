import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { evidence } from '../src/checks/evidence.js'
import { checkA11y } from '../src/checks/page/a11y.js'
import { headingExcerpts } from '../src/checks/page/content.js'
import { checkHeadings } from '../src/checks/page/headings.js'
import { checkImages } from '../src/checks/page/images.js'
import { extractFacts } from '../src/checks/page/index.js'
import { checkLinks } from '../src/checks/page/links.js'
import { checkProducts } from '../src/checks/page/products.js'
import { snippet } from '../src/checks/snippet.js'
import { parse } from '../src/parse.js'

// Work over page-sized input stays linear. A check runs on a page of size n and of size 4n: a linear check takes about
// 4 times as long, one that rescans the page for each element about 16 times. Comparing the two on one machine does not
// depend on how fast that machine is. After one warm-up run the sizes take turns, and each turn gives the ratio of the
// two times. The median ratio counts: a turn where load from other work slowed only one of the pages is an outlier on
// either side, and the median leaves it out.
const RUNS = 5
const MAX_RATIO = 8

// CPU time of this thread. Unlike a clock, it leaves out the time other processes have the CPU, and garbage collection
// and compiling on background threads.
const cpuMs = () => {
  const { user, system } = process.threadCpuUsage()
  return (user + system) / 1000
}

// The CPU clock of a CI runner can count in whole milliseconds, so a page that takes 1.4 ms measures 1 or 2 and the
// ratio of two such times can be off by a factor of 2. Each run checks enough copies of a page to last at least this
// long, and the time of one copy is the average.
const MIN_RUN_MS = 10
const MAX_COPIES = 20

// Garbage left by earlier work, such as parsing the pages, is collected before the clock starts. Otherwise the check
// pays for it, and pays more on the larger page: under load from other processes the background threads of the garbage
// collector fall behind and this thread does their work, which alone measured a linear check at over 8.
setFlagsFromString('--expose-gc')
const collectGarbage = runInNewContext('gc')

// Each copy is a page of its own, so nothing a check keeps per page carries over to the next one. The pages are
// prepared before the clock starts: parsed for a check, kept as text when parsing itself is measured.
function timed(check, html, prepare, copies = 1) {
  const inputs = Array.from({ length: copies }, () => prepare(html))
  collectGarbage()
  const start = cpuMs()
  for (const input of inputs) check(input)
  return (cpuMs() - start) / copies
}

// The median ratio of the second page's time to the first's, after one warm-up run of each, with the times of the turn
// that gave it. The number of copies is set from the first page, and both pages use it, so the larger one runs at least
// as long.
function medianRatio(check, first, second, prepare) {
  timed(check, first, prepare)
  timed(check, second, prepare)
  const once = timed(check, first, prepare)
  // A page that measures 0 ms gets MAX_COPIES, one that takes MIN_RUN_MS or longer gets 1.
  const copies = Math.max(1, Math.ceil(MIN_RUN_MS / Math.max(once, MIN_RUN_MS / MAX_COPIES)))
  const runs = Array.from({ length: RUNS }, () => [
    timed(check, first, prepare, copies),
    timed(check, second, prepare, copies)
  ])
  const [small, large] = runs.toSorted(([a, b], [c, d]) => b / a - d / c)[Math.floor(RUNS / 2)]
  return { ratio: large / small, small, large }
}

function assertLinear(check, n, page) {
  const { ratio, small, large } = medianRatio(check, page(n), page(4 * n), parse)
  assert.ok(
    ratio < MAX_RATIO,
    `The page of size ${4 * n} took ${ratio.toFixed(1)} times as long as the page of size ${n} (${small.toFixed(1)} ms, ${large.toFixed(1)} ms)`
  )
}

// Parsing takes about as long however deeply the same elements nest. Comparing sizes does not work here: a deep tree
// costs a little more per element even when parsing it is linear, so 4 times the depth measured over 6 times as long.
// A deep page against a flat page with as many elements measures up to about 1.7, and twice that under load, while
// work in the square of the depth makes the deep page 10 or more times slower.
const MAX_DEPTH_RATIO = 4

function assertDepthFree(n) {
  const flatPage = '<div>x</div>'.repeat(n)
  const deepPage = `${'<div>'.repeat(n)}x${'</div>'.repeat(n)}`
  const { ratio, small: flat, large: deep } = medianRatio(parse, flatPage, deepPage, (html) => html)
  assert.ok(
    ratio < MAX_DEPTH_RATIO,
    `${n} nested elements took ${ratio.toFixed(1)} times as long as ${n} flat ones (${flat.toFixed(1)} ms, ${deep.toFixed(1)} ms)`
  )
}

const repeat = (count, part) => Array.from({ length: count }, (_, i) => part(i)).join('')

test('large pages: deeply nested elements are parsed in one pass', () => {
  // parse5 before 8.1.1 searched its stack of open elements for each new element, so parsing took time in the square of
  // the nesting depth. cheerio still asks for parse5 7, and package.json overrides it.
  assertDepthFree(20000)
})

test('large pages: labelled fields are matched to their labels in one pass', () => {
  assertLinear(checkA11y, 1250, (n) => repeat(n, () => '<label><input type="checkbox"> x</label>'))
  assertLinear(checkA11y, 3000, (n) => repeat(n, (i) => `<label for="f${i}">x</label><input id="f${i}">`))
  assertLinear(checkA11y, 2000, (n) => `${'<label>x'.repeat(n)}<input>${'</label>'.repeat(n)}`)
})

test('large pages: evidence for sibling fields counts the siblings once', () => {
  assertLinear(checkA11y, 4000, (n) => repeat(n, () => '<input>'))
})

test('large pages: nested unnamed role=button elements do not each rescan the leaves inside them', () => {
  const depth = 200
  const leaves = '<b></b>'.repeat(40000)
  // An id keeps each selector short so only the button check's subtree walks are measured.
  const shallow = `<main><div id="b0" role="button">${leaves}</div>${repeat(depth - 1, (i) => `<div id="b${i + 1}" role="button"></div>`)}</main>`
  const deep = `<main>${repeat(depth, (i) => `<div id="b${i}" role="button">`)}${leaves}${'</div>'.repeat(depth)}</main>`
  const { ratio, small: flatTime, large: deepTime } = medianRatio(checkA11y, shallow, deep, parse)
  assert.ok(
    ratio < MAX_DEPTH_RATIO,
    `${depth} nested role=button elements took ${ratio.toFixed(1)} times as long as shallow ones (${flatTime.toFixed(1)} ms, ${deepTime.toFixed(1)} ms)`
  )
})

test('large pages: nested role=button elements with images do not each rescan the images inside them', () => {
  const depth = 200
  const leaves = '<b></b>'.repeat(40000)
  const image = '<img src="/a.png" alt="" width="1" height="1">'
  const shallow = `<main><div role="button">${image}${leaves}</div>${repeat(depth - 1, () => `<div role="button">${image}</div>`)}</main>`
  const deep = `<main>${repeat(depth, () => `<div role="button">${image}`)}${leaves}${'</div>'.repeat(depth)}</main>`
  const { ratio, small: flatTime, large: deepTime } = medianRatio(checkImages, shallow, deep, parse)
  assert.ok(
    ratio < MAX_DEPTH_RATIO,
    `${depth} nested role=button elements with images took ${ratio.toFixed(1)} times as long as shallow ones (${flatTime.toFixed(1)} ms, ${deepTime.toFixed(1)} ms)`
  )
})

test('large pages: aria-labelledby references are each looked up once', () => {
  assertLinear(checkLinks, 3000, (n) =>
    repeat(n, (i) => `<span id="l${i}">Item</span><a href="/${i}" aria-labelledby="l${i}"></a>`)
  )
})

test('large pages: aria-labelledby that repeats an id reads it once', () => {
  // Many links, so the page takes long enough to time. Each repeats the id of one large element, which a name that
  // read it every time would join over and over.
  const ids = 'l '.repeat(20)
  assertLinear(
    checkLinks,
    1500,
    (n) => `<div id="l">${'word '.repeat(n)}</div>${repeat(n, () => `<a href="/" aria-labelledby="${ids}"></a>`)}`
  )
})

test('large pages: nested aria-labelledby targets stop once the name is long enough', () => {
  // At 4 times the size the targets nest 400 deep, below the depth parse() caps the page at.
  assertLinear(checkLinks, 100, (n) => {
    const ids = Array.from({ length: n }, (_, i) => `n${i}`)
    const open = ids.map((id) => `<div id="${id}">${'<span>word</span> '.repeat(20)}`).join('')
    return `<a href="/" aria-labelledby="${ids.join(' ')}"></a>${open}${'</div>'.repeat(n)}`
  })
})

test('large pages: nested empty aria-labelledby targets reuse each child result', () => {
  // At 4 times the size the targets nest 400 deep, below the depth parse() caps the page at.
  assertLinear(checkLinks, 100, (n) => {
    const ids = Array.from({ length: n }, (_, i) => `n${i}`)
    const open = ids.map((id) => `<div id="${id}">${'<b></b>'.repeat(20)}`).join('')
    return `<a href="/" aria-labelledby="${ids.join(' ')}"></a>${open}${'</div>'.repeat(n)}`
  })
})

test('large pages: nested aria-labelledby targets with text only at the bottom reuse each child result', () => {
  // At 4 times the size the targets nest 240 deep, below the depth parse() caps the page at.
  assertLinear(checkLinks, 60, (n) => {
    const ids = Array.from({ length: n }, (_, i) => `n${i}`)
    const open = ids.map((id) => `<div id="${id}">${'<b></b>'.repeat(30)}`).join('')
    return `<a href="/" aria-labelledby="${ids.join(' ')}"></a>${open}x${'</div>'.repeat(n)}`
  })
})

test('large pages: a large element that many aria-labelledby point at is read once', () => {
  // Each field has an id, so the selector in the evidence for a nameless field is that id and only names are measured.
  const fields = (n) => repeat(n, (i) => `<input id="f${i}" aria-labelledby="l">`)
  assertLinear(checkA11y, 3000, (n) => `<div id="l">${repeat(n, () => '<b>word</b>')}</div>${fields(n)}`)
  // An empty target leaves the fields without a name, so the check also looks for a name set by script.
  assertLinear(checkA11y, 1500, (n) => `<div id="l">${repeat(n, () => '<b></b>')}</div>${fields(n)}`)
})

test('large pages: a long name that many links share is judged once for generic wording', () => {
  assertLinear(
    checkLinks,
    6000,
    (n) => `<div id="l">${'!'.repeat(25 * n)}</div>${repeat(n, () => '<a href="/" aria-labelledby="l"></a>')}`
  )
})

test('large pages: a link holding many decorative images is judged once', () => {
  assertLinear(
    checkImages,
    1000,
    (n) => `<a href="/">${repeat(n, () => '<img src="/a.png" alt="" width="1" height="1">')}</a>`
  )
})

test('large pages: nested elements with issues serialize only the start of their markup', () => {
  // Each heading has a context and evidence. The page grows in depth and in content together, since depth is capped.
  const contextOfHeadings = ($) => $('h2').each((_, el) => void [snippet($, el), evidence($, el)])
  assertLinear(
    contextOfHeadings,
    60,
    (n) => `${'<h2><span>'.repeat(n)}${'<i>word</i>'.repeat(20 * n)}${'</span></h2>'.repeat(n)}`
  )
})

test('large pages: a heading holding many images is judged once', () => {
  assertLinear(checkHeadings, 5000, (n) => `<h1>Title</h1><h2>${repeat(n, () => '<img src="/a.png" alt="">')}</h2>`)
})

test('large pages: nested headings do not each look through everything inside them', () => {
  // At 4 times the size the headings nest 240 deep, two elements each, below the depth parse() caps the page at.
  assertLinear(
    checkHeadings,
    3000,
    (n) => `<h1>Title</h1>${'<h2><span>'.repeat(n / 50)}${'<i></i>'.repeat(n)}${'</span></h2>'.repeat(n / 50)}`
  )
})

test('large pages: nested headings show only the start of their text in an issue', () => {
  // At 4 times the size the headings nest 120 deep for skipped levels and 240 deep for h1s, below the depth cap. An id
  // keeps each selector short: a path through every heading above would grow with the depth on its own.
  const words = (n) => repeat(n, () => '<i>word</i>')
  const open = (n) => repeat(n / 100, (i) => `<h2><span><h4 id="h${i}"><span>`)
  const skipped = (n) => `<h1>Title</h1>${open(n)}${words(n)}${'</span></h4></span></h2>'.repeat(n / 100)}`
  assertLinear(checkHeadings, 3000, skipped)
  const h1s = (n) => `${repeat(n / 50, (i) => `<h1 id="t${i}"><span>`)}${words(n)}${'</span></h1>'.repeat(n / 50)}`
  assertLinear(checkHeadings, 3000, h1s)
})

test('large pages: a long section under a heading is read only up to the excerpt', () => {
  assertLinear(headingExcerpts, 16000, (n) => `<h1>Title</h1><p>${repeat(n, () => '<b>word</b> ')}</p><h2>Next</h2>`)
})

test('large pages: nested h1s each keep only the start of their text as a fact', () => {
  // At 4 times the size the h1s nest 240 deep, two elements each, below the depth parse() caps the page at. An id keeps
  // each selector short: a path through every h1 above would grow with the depth on its own.
  const words = (n) => repeat(n, () => '<i>word</i> ')
  const h1s = (n) => `${repeat(n / 50, (i) => `<h1 id="t${i}"><span>`)}${words(n)}${'</span></h1>'.repeat(n / 50)}`
  assertLinear(($) => extractFacts($, 'https://a.test/'), 3000, h1s)
})

const jsonLd = (graph) => `<script type="application/ld+json">${JSON.stringify({ '@graph': graph })}</script>`
const productNode = (i, fields) => ({
  '@type': 'Product',
  '@id': `#p${i}`,
  offers: { '@type': 'Offer', price: '1' },
  ...fields
})

test('large pages: many products are told apart and read for shipping and returns in one pass', () => {
  // No offer gives shipping or returns, so each product looks for an Organization that does.
  assertLinear(checkProducts, 300, (n) =>
    jsonLd(Array.from({ length: n }, (_, i) => productNode(i, { name: `P${i}`, url: `https://a.test/p${i}` })))
  )
})

test('large pages: many nodes of one product are checked against the site name once', () => {
  const organization = { '@type': 'Organization', name: 'Shop' }
  assertLinear(checkProducts, 300, (n) =>
    jsonLd([organization, ...Array.from({ length: n }, (_, i) => productNode(i, { name: 'P', brand: 'Shop' }))])
  )
})

test('large pages: the variants of a ProductGroup are each matched once', () => {
  // The variants name the group with isVariantOf, and as many other products are not variants of it.
  const group = { '@type': 'ProductGroup', '@id': '#g', name: 'G', hasVariant: [] }
  assertLinear(checkProducts, 300, (n) =>
    jsonLd([
      group,
      ...Array.from({ length: n }, (_, i) => productNode(i, { isVariantOf: { '@id': '#g' } })),
      ...Array.from({ length: n }, (_, i) => productNode(n + i, { name: `P${i}` }))
    ])
  )
  // The group lists its variants with hasVariant, and as many other products are not among them.
  assertLinear(checkProducts, 300, (n) =>
    jsonLd([
      { ...group, hasVariant: Array.from({ length: n }, (_, i) => ({ '@id': `#v${i}` })) },
      ...Array.from({ length: n }, (_, i) => productNode(i, { name: `P${i}` }))
    ])
  )
})

test('large pages: a large node that many entries refer to is not copied for each', () => {
  // Every offer of the product is a { @id } reference to one Offer with as many properties as there are references.
  assertLinear(checkProducts, 500, (n) => {
    const offer = Object.fromEntries([
      ['@type', 'Offer'],
      ['@id', '#o'],
      ...Array.from({ length: n }, (_, i) => [`k${i}`, 1])
    ])
    const references = Array.from({ length: n }, () => ({ '@id': '#o' }))
    return jsonLd([offer, { '@type': 'Product', name: 'X', offers: references }])
  })
})
