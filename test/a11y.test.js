import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { checkA11y } from '../src/checks/page/a11y.js'
import { checkImages } from '../src/checks/page/images.js'
import { checkHtml } from '../src/checks/page/index.js'
import { checkLinks } from '../src/checks/page/links.js'
import { parse } from '../src/parse.js'

const types = (issues) => issues.map((i) => i.type)
const a11y = (html) => types(checkA11y(parse(`<main>${html}</main>`)))
const links = (html) => types(checkLinks(parse(html)))

test('forms: a field with no label is an error', () => {
  assert.deepEqual(a11y('<input type="text" name="q">'), ['form-input-no-label'])
  assert.deepEqual(a11y('<select><option>a</option></select>'), ['form-input-no-label'])
})

test('forms: wrapping label, for label, aria-label, aria-labelledby and title name a field', () => {
  assert.deepEqual(a11y('<label>Name <input type="text"></label>'), [])
  assert.deepEqual(a11y('<label for="n">Name</label><input id="n">'), [])
  assert.deepEqual(a11y('<input aria-label="Search">'), [])
  assert.deepEqual(a11y('<span id="l">Email</span><input aria-labelledby="l">'), [])
  assert.deepEqual(a11y('<input title="Search">'), [])
})

test('forms: buttons, hidden fields and image inputs need no label', () => {
  assert.deepEqual(a11y('<input type="hidden"><input type="submit"><input type="image" alt="Go">'), [])
})

test('forms: an aria-labelledby that points at nothing does not name the field', () => {
  const issues = checkA11y(parse('<main><input aria-labelledby="gone"></main>'))
  assert.deepEqual(types(issues), ['form-input-no-label'])
  assert.match(issues[0].message, /aria-labelledby/)
  assert.deepEqual(a11y('<input aria-labelledby="gone" aria-label="Search">'), [])
})

test('forms: an empty label does not name the field', () => {
  assert.deepEqual(a11y('<label for="n"></label><input id="n">'), ['form-input-no-label'])
})

test('duplicate ids: unreferenced is a best-practice warning, referenced is an accessibility error', () => {
  const plain = checkA11y(parse('<main><p id="a"></p><p id="a"></p></main>'))
  assert.deepEqual(types(plain), ['duplicate-id'])
  assert.equal(plain[0].severity, 'warning')
  assert.equal(plain[0].category, 'best-practice')
  const used = checkA11y(parse('<main><label for="a">x</label><input id="a"><p id="a"></p></main>'))
  assert.equal(used[0].severity, 'error')
  assert.equal(used[0].category, 'accessibility')
  assert.deepEqual(a11y('<p id="a"></p><p id="b"></p>'), [])
})

test('landmarks: a page without <main> or role=main gets an info hint', () => {
  assert.deepEqual(types(checkA11y(parse('<p>hi</p>'))), ['missing-main-landmark'])
  assert.deepEqual(types(checkA11y(parse('<div role="main"></div>'))), [])
})

test('links: no text, aria-label or title is an error', () => {
  assert.deepEqual(links('<a href="/a"></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/a"><svg></svg></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/a">Pricing</a>'), [])
  assert.deepEqual(links('<a href="/a" aria-label="Pricing"></a>'), [])
  assert.deepEqual(links('<a href="/a" title="Pricing"></a>'), [])
})

test('links: aria-labelledby and svg titles give a name, a broken aria-labelledby does not', () => {
  assert.deepEqual(links('<span id="l">Pricing</span><a href="/a" aria-labelledby="l"></a>'), [])
  assert.deepEqual(links('<a href="/a"><svg><title>Pricing</title></svg></a>'), [])
  assert.deepEqual(links('<a href="/a" aria-labelledby="gone"></a>'), ['link-no-name'])
})

test('links: an image-only link is left to the image checks, with no duplicate finding', () => {
  const html = '<a href="/a"><img src="/a.png" alt="" width="1" height="1"></a>'
  assert.deepEqual(links(html), [])
  assert.deepEqual(types(checkImages(parse(html))), ['empty-alt-in-link'])
  assert.deepEqual(
    types(checkImages(parse('<a href="/a" aria-label="Home"><img src="/a.png" alt="" width="1" height="1"></a>'))),
    ['empty-alt']
  )
})

test('links: generic text and placeholder hrefs are info hints', () => {
  const generic = checkLinks(parse('<a href="/a">Click here!</a><a href="/b">Read more</a>'))
  assert.deepEqual(types(generic), ['link-generic-text', 'link-generic-text'])
  assert.ok(generic.every((i) => i.severity === 'info'))
  const empty = checkLinks(parse('<a href="#">Menu</a><a href="javascript:void(0)">Open</a>'))
  assert.deepEqual(types(empty), ['link-empty-href', 'link-empty-href'])
  assert.ok(empty.every((i) => i.severity === 'info'))
  assert.deepEqual(links('<a href="#top">Back to top</a><a name="x">anchor</a>'), [])
})

test('links: target=_blank is not flagged, modern browsers imply noopener', () => {
  assert.deepEqual(links('<a href="https://x.test" target="_blank">External</a>'), [])
})

test('names: aria-labelledby resolves image alt, aria-label and svg titles of the referenced element', () => {
  assert.deepEqual(a11y('<span id="l"><img alt="Search"></span><input aria-labelledby="l">'), [])
  assert.deepEqual(a11y('<span id="l"><b aria-label="Search"></b></span><input aria-labelledby="l">'), [])
  assert.deepEqual(links('<span id="l"><img alt="Pricing"></span><a href="/a" aria-labelledby="l"></a>'), [])
  assert.deepEqual(a11y('<span id="l" hidden>Search</span><input aria-labelledby="l">'), [])
})

test('names: an image-only link named through aria-labelledby is not reported by the image check', () => {
  const img = (alt) => `<img src="/a.png" alt="${alt}" width="1" height="1">`
  const html = `<span id="l">${img('Search')}</span><a href="/a" aria-labelledby="l">${img('')}</a>`
  assert.deepEqual(types(checkImages(parse(html))), ['empty-alt'])
})

test('names: aria-labelledby that references itself or another reference does not loop', () => {
  assert.deepEqual(a11y('<input id="a" aria-labelledby="a">'), ['form-input-no-label'])
  assert.deepEqual(
    a11y(
      '<span id="a" aria-labelledby="b">x</span><span id="b" aria-labelledby="a">y</span><input aria-labelledby="a">'
    ),
    []
  )
})

test('names: aria-labelledby reads each id once', () => {
  assert.deepEqual(links('<span id="l">here</span><a href="/a" aria-labelledby="l l"></a>'), ['link-generic-text'])
})

test('names: long whitespace runs and long names still work past the name cap', () => {
  assert.deepEqual(links(`<a href="/a">here${' '.repeat(600)}about pricing</a>`), [])
  assert.deepEqual(links(`<a href="/a"><span>here</span>${' '.repeat(600)}<span>about pricing</span></a>`), [])
  assert.deepEqual(links(`<a href="/a" aria-label="here${' '.repeat(600)}about pricing"></a>`), [])
  assert.deepEqual(links(`<a href="/a">${'a'.repeat(600)}</a>`), [])
  assert.deepEqual(links(`<a href="/a" aria-label="${'a'.repeat(600)}"></a>`), [])
})

test('names: explicitly hidden descendants do not name a link', () => {
  assert.deepEqual(links('<a href="/"><span aria-hidden="true">Home</span></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/"><span hidden>Home</span></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/"><span aria-hidden="true">x</span> Home</a>'), [])
})

test('names: content set by script counts once hidden content is looked at, as for an aria-labelledby target', () => {
  // The same hidden span is first part of a link's own content, where it adds nothing, and then the target of
  // another link's aria-labelledby, where hidden content counts.
  const html =
    '<a href="/a"><span id="l" aria-hidden="true"><b x-text="t"></b></span></a><a href="/b" aria-labelledby="l"></a>'
  assert.deepEqual(links(html), ['link-no-name'])
})

test('names: script, style and noscript content does not name a link', () => {
  assert.deepEqual(links('<a href="/a"><style>.a{}</style></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/a"><script>x()</script></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/a"><noscript>click here</noscript></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/a">Read more<noscript> about pricing</noscript></a>'), ['link-generic-text'])
})

test('labels: an explicit for wins over a wrapping label', () => {
  assert.deepEqual(a11y('<label for="other">Name<input id="n"></label>'), ['form-input-no-label'])
  assert.deepEqual(a11y('<label for="">Name<input id="n"></label>'), ['form-input-no-label'])
  assert.deepEqual(a11y('<label for="n">Name<input id="n"></label>'), [])
})

test('labels: a for names every field with that id, an empty for names none', () => {
  assert.deepEqual(a11y('<label for="n">Name</label><input id="n"><input id="n">'), ['duplicate-id'])
  assert.deepEqual(a11y('<label for="">Name</label><input id="">'), ['form-input-no-label'])
})

test('labels: a wrapping label without for names only its first labelable descendant', () => {
  assert.deepEqual(a11y('<label>Name <input id="a"><input id="b"></label>'), ['form-input-no-label'])
  assert.deepEqual(a11y('<label>Name <button>Go</button><input></label>'), ['form-input-no-label'])
})

test('labels: nested labels each name their own first labelable descendant', () => {
  assert.deepEqual(a11y('<label>Name <label><input></label></label>'), [])
  assert.deepEqual(a11y('<label>Name <label>Inner</label><input></label>'), [])
  assert.deepEqual(a11y('<label>Name <label for="x">Other</label><input></label>'), [])
  assert.deepEqual(a11y('<label>Name <label>Inner<input id="a"></label><input id="b"></label>'), [
    'form-input-no-label'
  ])
})

test('labels: a wrapping label does not name a field after it', () => {
  assert.deepEqual(a11y('<label>Name <label>Inner</label></label><input>'), ['form-input-no-label'])
})

test('names: aria-labelledby joins the names of its targets with one space, skipping empty ones', () => {
  const targets = '<span id="a"> Read </span><span id="b"></span><span id="c">more </span>'
  assert.deepEqual(links(`${targets}<a href="/" aria-labelledby="a b c"></a>`), ['link-generic-text'])
  assert.deepEqual(links(`${targets}<a href="/" aria-labelledby="b"></a>`), ['link-no-name'])
})

test('names: a directly referenced image names with its own alt', () => {
  assert.deepEqual(a11y('<img id="l" alt="Search"><input aria-labelledby="l">'), [])
  assert.deepEqual(links('<img id="l" alt="Pricing"><a href="/a" aria-labelledby="l"></a>'), [])
  assert.deepEqual(a11y('<img id="l" alt=""><input aria-labelledby="l">'), ['form-input-no-label'])
})

test('names: a hidden referenced target keeps its hidden descendants, ordinary links do not', () => {
  assert.deepEqual(a11y('<span id="l" hidden><span hidden>Search</span></span><input aria-labelledby="l">'), [])
  assert.deepEqual(links('<a href="/"><span><span hidden>Home</span></span></a>'), ['link-no-name'])
})

test('links: a hidden image does not hide a nameless link from both checkers', () => {
  const img = (attrs, alt) => `<img ${attrs} src="/a.png" alt="${alt}" width="1" height="1">`
  const hidden = `<a href="/">${img('aria-hidden="true"', 'Home')}</a>`
  assert.deepEqual(links(hidden), ['link-no-name'])
  const wrapped = `<a href="/"><span hidden>${img('', 'Home')}</span></a>`
  assert.deepEqual(links(wrapped), ['link-no-name'])
  assert.deepEqual(links(`<a href="/">${img('', '')}</a>`), [])
})

test('images: a hidden image with alt does not stop empty-alt-in-link for a visible decorative image', () => {
  const img = (attrs, alt) => `<img ${attrs} src="/a.png" alt="${alt}" width="1" height="1">`
  const html = `<a href="/">${img('aria-hidden="true"', 'Home')}${img('', '')}</a>`
  assert.deepEqual(types(checkImages(parse(html))), ['empty-alt-in-link'])
})

test('names: text, aria-label, title or alt set by script names a link', () => {
  assert.deepEqual(links('<a href="/" v-text="label"></a>'), [])
  assert.deepEqual(links('<a href="/" :aria-label="label"></a>'), [])
  assert.deepEqual(links('<a href="/" [attr.title]="label"></a>'), [])
  assert.deepEqual(links('<a href="/"><span x-text="label"></span></a>'), [])
  assert.deepEqual(links('<a href="/" aria-labelledby="l"></a><span id="l" ng-bind="label"></span>'), [])
  assert.deepEqual(
    links('<a href="/" aria-labelledby="l"></a><img id="l" src="/a.png" alt="" :aria-label="label">'),
    []
  )
  assert.deepEqual(links('<a href="/"><span aria-hidden="true" v-text="label"></span></a>'), ['link-no-name'])
  assert.deepEqual(links('<a href="/"><noscript><span v-text="label"></span></noscript></a>'), ['link-no-name'])
})

test('names: link text set by script is not judged for its wording', () => {
  assert.deepEqual(links('<a href="/a" v-text="label">Read more</a>'), [])
  assert.deepEqual(links('<a href="/a">Read <span x-text="label">more</span></a>'), [])
  assert.deepEqual(links('<a href="/a" :class="c">Read more</a>'), ['link-generic-text'])
})

test('names: a link named by script leaves its decorative image alone', () => {
  const html = '<a href="/" :aria-label="label"><img src="/a.png" alt="" width="1" height="1"></a>'
  assert.deepEqual(types(checkImages(parse(html))), ['empty-alt'])
})

test('forms: a name set by script names a field, v-model alone does not', () => {
  assert.deepEqual(a11y('<input :aria-label="label">'), [])
  assert.deepEqual(a11y('<input x-bind:title="label">'), [])
  assert.deepEqual(a11y('<label for="n" v-text="label"></label><input id="n">'), [])
  assert.deepEqual(a11y('<label><span x-text="label"></span><input></label>'), [])
  assert.deepEqual(a11y('<select v-model="shop"><option v-for="s in shops" :value="s.id">a</option></select>'), [
    'form-input-no-label'
  ])
  // A field's own content is not its name.
  assert.deepEqual(a11y('<textarea v-text="note"></textarea>'), ['form-input-no-label'])
})

test('names: a shop page whose images, alts and headings are set by Vue and Alpine', async () => {
  const html = await readFile(new URL('./fixtures/script-bindings.html', import.meta.url), 'utf8')
  const found = types(checkHtml(parse(html)))
  const watched = ['missing-src', 'missing-alt', 'empty-alt', 'empty-alt-in-link', 'empty-heading', 'link-no-name']
  assert.deepEqual(
    found.filter((type) => watched.includes(type)),
    []
  )
  // The country list has no label, v-model does not give it one.
  assert.deepEqual(
    found.filter((type) => type === 'form-input-no-label'),
    ['form-input-no-label']
  )
})

test('buttons: an empty or svg-only button is an error, text, aria-label, title and svg title name it', () => {
  const issues = checkA11y(parse('<main><button><svg></svg></button><button></button></main>'))
  assert.deepEqual(types(issues), ['button-no-name', 'button-no-name'])
  assert.equal(issues[0].severity, 'error')
  assert.equal(issues[0].category, 'accessibility')
  assert.equal(issues[0].message, 'Button has no accessible name (no text, aria-label or title)')
  assert.match(issues[0].source, /name-role-value/)
  assert.deepEqual(a11y('<button>Save</button>'), [])
  assert.deepEqual(a11y('<button aria-label="Menu"><svg></svg></button>'), [])
  assert.deepEqual(a11y('<button title="Close"></button>'), [])
  assert.deepEqual(a11y('<button><svg><title>Close</title></svg></button>'), [])
})

test('buttons: labels, aria-hidden, script bindings and image-only buttons', () => {
  assert.deepEqual(a11y('<label for="b">Open</label><button id="b"><svg></svg></button>'), [])
  assert.deepEqual(a11y('<label>Open <button><svg></svg></button></label>'), [])
  assert.deepEqual(a11y('<button aria-hidden="true"><svg></svg></button>'), [])
  assert.deepEqual(a11y('<button :aria-label="label"><svg></svg></button>'), [])
  for (const imgBtn of [
    '<button><img src="/a.png" alt="" width="1" height="1"></button>',
    '<div role="button"><img src="/a.png" alt="" width="1" height="1"></div>'
  ]) {
    assert.deepEqual(a11y(imgBtn), [], imgBtn)
    assert.deepEqual(types(checkImages(parse(imgBtn))), ['empty-alt-in-link'], imgBtn)
  }
  const namedImgBtn = '<div role="button" aria-label="Close"><img src="/a.png" alt="" width="1" height="1"></div>'
  assert.deepEqual(types(checkImages(parse(namedImgBtn))), ['empty-alt'])
})

test('buttons: role=button is checked unless it is a link with href, img or input', () => {
  assert.deepEqual(a11y('<div role="button"><svg></svg></div>'), ['button-no-name'])
  assert.deepEqual(a11y('<div role="button" aria-label="Close"><svg></svg></div>'), [])
  assert.deepEqual(a11y('<a href="/go" role="button"></a>'), [])
  assert.deepEqual(links('<a href="/go" role="button"></a>'), ['link-no-name'])
  assert.deepEqual(a11y('<a role="button"></a>'), ['button-no-name'])
  assert.deepEqual(a11y('<img role="button" alt="Close" src="x.png">'), [])
  assert.deepEqual(
    types(checkImages(parse('<img role="button" alt="Close" src="x.png">'))).filter((t) =>
      ['missing-alt', 'empty-alt', 'empty-alt-in-link'].includes(t)
    ),
    []
  )
  assert.deepEqual(a11y('<input type="button" role="button" value="Go">'), [])
})

test('buttons: a broken aria-labelledby gives a clearer message', () => {
  const issues = checkA11y(parse('<main><button aria-labelledby="nope"><svg></svg></button></main>'))
  assert.deepEqual(types(issues), ['button-no-name'])
  assert.match(issues[0].message, /aria-labelledby/)
  assert.deepEqual(a11y('<span id="l">Close</span><button aria-labelledby="l"><svg></svg></button>'), [])
})

test('images: an image that is itself a button or link needs a name besides its empty alt', () => {
  const msg = 'Image is itself a button or link but has empty alt and no other name'
  const img = (attrs) => `<img src="/a.png" width="1" height="1" ${attrs}>`

  for (const html of [
    img('role="button" alt=""'),
    img('role="link" alt=""'),
    img('role="BUTTON" alt=""'),
    img('role="button" alt="" aria-labelledby="gone"')
  ]) {
    const issues = checkImages(parse(html))
    assert.deepEqual(types(issues), ['empty-alt-in-link'], html)
    assert.equal(issues[0].severity, 'error', html)
    assert.equal(issues[0].category, 'accessibility', html)
    assert.equal(issues[0].message, msg, html)
  }

  for (const html of [
    img('role="button" alt="" aria-label="Close"'),
    img('role="button" alt="" title="Close"'),
    `<span id="l">Close</span>${img('role="button" alt="" aria-labelledby="l"')}`,
    img('role="button" alt="" :aria-label="x"'),
    img('role="button" alt="" aria-hidden="true"'),
    img('role="presentation" alt=""'),
    img('role="img" alt=""')
  ]) {
    const issues = checkImages(parse(html))
    assert.deepEqual(types(issues), ['empty-alt'], html)
    assert.equal(issues[0].severity, 'info', html)
  }

  const nested = `<a href="/">${img('role="button" alt=""')}</a>`
  const nestedImages = checkImages(parse(nested))
  assert.deepEqual(types(nestedImages), ['empty-alt-in-link'])
  assert.equal(nestedImages[0].message, msg)
  assert.deepEqual(a11y(nested), [])
  assert.deepEqual(links(nested), [])
})
