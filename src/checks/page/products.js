// pageProducts(): the Product markup stored in the facts.
import { SOURCES } from '../../sources.js'
import { MAX_URL } from '../../text.js'
import { seoIssue } from '../snippet.js'
import { idIndex, nameOf, pageObjects, text, textValue, typesOf } from './json-ld.js'
import { metaContent, ogSelector } from './signals.js'

const MAX_PRODUCTS = 10
const MAX_AVAILABILITY = 5
// The types of the business behind the site, besides any type ending in Store or Business, such as ClothingStore.
const ORGANIZATION_TYPES = new Set(['Organization', 'Corporation'])
const IDENTIFIERS = ['gtin', 'gtin8', 'gtin12', 'gtin13', 'gtin14', 'isbn']

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const objects = (value) => [value].flat().filter(isObject)
// A policy value that says something: a text such as a URL, an object with properties, or a list with one of them.
// A blank text, an empty object or list and true or false do not. A list inside the list is not looked into, so a
// deeply nested value cannot overflow the stack.
const givenItem = (value) =>
  typeof value === 'string' ? value.trim() !== '' : isObject(value) && Object.keys(value).length > 0
const given = (value) => (Array.isArray(value) ? value.some(givenItem) : givenItem(value))
const idOf = (node) => (typeof node['@id'] === 'string' ? node['@id'] : null)
// An object written inline or as a { @id } reference to another node of the page, followed one step, its own
// properties winning. The node it refers to is its prototype rather than copied into it, so a large node that many
// entries refer to is not copied for each. The properties are defined, not assigned, so a "__proto__" key from
// JSON.parse stays a property.
function resolved(entry, byId) {
  const target = byId.get(idOf(entry))
  return target ? Object.defineProperties(Object.create(target), Object.getOwnPropertyDescriptors(entry)) : entry
}

const isProduct = (node) => typesOf(node).some((type) => type === 'Product' || type === 'ProductGroup')
const isGroup = (node) => typesOf(node).includes('ProductGroup')
const isOrganization = (node) =>
  typesOf(node).some((type) => ORGANIZATION_TYPES.has(type) || /(Store|Business)$/.test(type))

// A price as Google reads it: a number, or a string of digits with a dot for decimals. "19,90" and "1,299.00" are
// not prices, Google asks for a dot and no thousands separator.
function amount(value) {
  const first = Array.isArray(value) ? value[0] : value
  const number = typeof first === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(first) ? Number(first) : first
  // A string of hundreds of digits is Infinity, which is no price either.
  return typeof number === 'number' && Number.isFinite(number) ? number : null
}

const priceSpecification = (offer) => objects(offer.priceSpecification)[0] ?? {}

const offerPrices = (offer) =>
  [offer.price, priceSpecification(offer).price, offer.lowPrice, offer.highPrice].map(amount).filter((n) => n !== null)

const offerCurrency = (offer) => textValue(offer.priceCurrency) ?? textValue(priceSpecification(offer).priceCurrency)

// "https://schema.org/InStock" and "InStock" are the same value, so the facts keep the short form.
const availability = (offer) => textValue(offer.availability)?.replace(/^https?:\/\/schema\.org\//i, '') ?? null

// The first image address of a URL, a list of them or an ImageObject.
function imageUrl(value) {
  for (const item of [value].flat()) {
    const url = isObject(item)
      ? (textValue(item.url, MAX_URL) ?? textValue(item.contentUrl, MAX_URL))
      : text(item, MAX_URL)
    if (url) return url
  }
  return null
}

// The price range is in the first currency an offer with a price gives: offers in another currency or without one
// are left out, their prices do not compare. When no priced offer names a currency, the range covers every price and
// has none. With no price Google can read, the currency is the first one any offer gives. The extremes are found with
// reduce, a spread of a page's worth of prices can exceed the argument limit.
function offerSummary(offers) {
  if (offers.length === 0) return null
  const priced = offers.filter((offer) => offerPrices(offer).length > 0)
  const rangeCurrency = priced.map(offerCurrency).find(Boolean) ?? null
  const prices = priced.filter((offer) => offerCurrency(offer) === rangeCurrency).flatMap(offerPrices)
  return {
    count: offers.length,
    lowPrice: prices.length ? prices.reduce((a, b) => Math.min(a, b)) : null,
    highPrice: prices.length ? prices.reduce((a, b) => Math.max(a, b)) : null,
    priceCurrency: prices.length ? rangeCurrency : (offers.map(offerCurrency).find(Boolean) ?? null),
    availability: [...new Set(offers.map(availability).filter(Boolean))].slice(0, MAX_AVAILABILITY)
  }
}

function rating(node) {
  const aggregate = objects(node.aggregateRating)[0]
  const value = aggregate ? amount(aggregate.ratingValue) : null
  return value === null ? null : { value, count: amount(aggregate.reviewCount) ?? amount(aggregate.ratingCount) }
}

// Whether an Organization of the page gives `key`. Google reads shipping and return details there too, usually from
// the home page. Read once for the page, not for each product.
const organizationGives = (nodes, key) => nodes.some((node) => isOrganization(node) && given(node[key]))

// Where the shipping or return details are: on an offer, on the Organization, or nowhere on this page.
function policyPlace(offers, offerKey, onOrganization) {
  if (offers.some((offer) => given(offer[offerKey]))) return 'offer'
  return onOrganization ? 'organization' : null
}

const groupOf = (node, byId) => byId.get(objects(node.isVariantOf).map(idOf)[0])

// The variants of each ProductGroup on the page: its hasVariant entries, inline or { @id } references, and the
// Products whose isVariantOf refers to it. A Product the group already lists by @id is not added again.
function variantsByGroup(nodes, byId) {
  const groups = new Map()
  const listed = new Map()
  for (const group of nodes.filter(isGroup)) {
    const variants = objects(group.hasVariant).map((entry) => resolved(entry, byId))
    groups.set(group, variants)
    listed.set(group, new Set(variants.map(idOf).filter(Boolean)))
  }
  for (const node of nodes.filter((n) => isProduct(n) && !isGroup(n))) {
    const group = groupOf(node, byId)
    const id = idOf(node)
    if (!groups.has(group) || (id && listed.get(group).has(id))) continue
    groups.get(group).push(node)
    if (id) listed.get(group).add(id)
  }
  return groups
}

// A Product that is a variant of a ProductGroup on the page is read as part of its group, not as a product of its own.
// `variantIds` are the @ids of the variants of every group.
function isVariant(node, groups, variantIds, byId) {
  if (isGroup(node)) return false
  const id = idOf(node)
  return groups.has(groupOf(node, byId)) || Boolean(id && variantIds.has(id))
}

// The address that names a product. Shopify adds ?variant= for a variant of the same product, other parameters, such
// as ?id=, can tell products apart, so only that one is dropped.
function productUrl(value) {
  try {
    const url = new URL(value)
    url.searchParams.delete('variant')
    url.hash = ''
    return url.href
  } catch {
    return value
  }
}

// The first value `read` finds in the product, its variants and, where passed, their offers.
const first = (members, read) => members.map(read).find(Boolean) ?? null

// One product of the page with its variants, as the facts describe it, plus what the checks need beyond that:
// `id` and `url` to tell two nodes of one product from two products, and its offers, each checked on its own.
// `organization` says whether an Organization of the page gives shipping and return details.
function describe(node, variants, byId, organization) {
  const members = [node, ...variants]
  const offers = members.flatMap((member) => objects(member.offers).map((offer) => resolved(offer, byId)))
  // Shopify themes write the sku and barcode of each variant on its offer.
  const withOffers = [...members, ...offers]
  return {
    id: idOf(node),
    url: productUrl(textValue(node.url, MAX_URL)),
    offers,
    fact: {
      types: typesOf(node),
      name: textValue(node.name),
      brand: first(members, (member) =>
        [member.brand]
          .flat()
          .map((brand) => nameOf(brand, byId))
          .find(Boolean)
      ),
      sku: first(withOffers, (item) => textValue(item.sku)),
      gtin: first(withOffers, (item) => IDENTIFIERS.map((key) => textValue(item[key])).find(Boolean)),
      mpn: first(withOffers, (item) => textValue(item.mpn)),
      image: first(members, (member) => imageUrl(member.image)),
      offers: offerSummary(offers),
      shipping: policyPlace(offers, 'shippingDetails', organization.shipping),
      returnPolicy: policyPlace(offers, 'hasMerchantReturnPolicy', organization.returnPolicy),
      rating: rating(node)
    }
  }
}

// Every product of the page, a ProductGroup with its variants counted once. Only nodes at the top of a JSON-LD block
// or in its @graph are read, so the products of an ItemList on a collection page are not. `all` is every JSON-LD
// object of the page.
function products(all) {
  const nodes = all.filter((node) => typesOf(node).length > 0)
  const byId = idIndex(all)
  const groups = variantsByGroup(nodes, byId)
  const variantIds = new Set([...groups.values()].flat().map(idOf).filter(Boolean))
  const organization = {
    shipping: organizationGives(nodes, 'hasShippingService'),
    returnPolicy: organizationGives(nodes, 'hasMerchantReturnPolicy')
  }
  return nodes
    .filter((node) => isProduct(node) && !isVariant(node, groups, variantIds, byId))
    .map((node) => describe(node, groups.get(node) ?? [], byId, organization))
}

// What the Product markup of the page says, at most MAX_PRODUCTS products.
export const pageProducts = ($) =>
  products(pageObjects($))
    .slice(0, MAX_PRODUCTS)
    .map((product) => product.fact)

const sameName = (a, b) => Boolean(a && b) && a.toLowerCase() === b.toLowerCase()

// What makes two nodes one product: a shared @id, url or name, such as the theme's Product and the one a reviews app
// adds. A name is compared without case.
const productKeys = ({ id, url, fact }) =>
  [id && `id ${id}`, url && `url ${url}`, fact.name && `name ${fact.name.toLowerCase()}`].filter(Boolean)

// The products of the page with the nodes of each one together, in the order each product first appears. Nodes that
// share a key are joined, and so are nodes joined through a third one. Each node points at a node of its product, and
// the root of those pointers names the product, so the nodes are grouped in one pass however many there are.
function byProduct(list) {
  const parent = list.map((_, i) => i)
  const root = (i) => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const firstWithKey = new Map()
  list.forEach((product, i) => {
    for (const key of productKeys(product)) {
      if (firstWithKey.has(key)) parent[root(i)] = root(firstWithKey.get(key))
      else firstWithKey.set(key, i)
    }
  })
  return [...Map.groupBy(list, (_, i) => root(i)).values()]
}

// The nodes with offers of the product a page is about, when it is about one: every product node is the same
// product. Google reads each node, so an incomplete one counts even next to a complete one. A collection page lists
// several products, or none outside an ItemList, so it gets no product checks.
const soleProductNodes = (groups) => (groups.length === 1 ? groups[0].filter((product) => product.fact.offers) : [])

// The product an issue is about: its name, else its type. Two pages with the same gaps but different products stay
// apart in the digest, so each keeps its own message.
const productContext = ({ fact }) => (fact.name ? `"name": "${fact.name}"` : `"@type": "${fact.types.join(', ')}"`)

const isAggregate = (offer) => typesOf(offer).includes('AggregateOffer')

// What a merchant listing needs besides the name, which missing-schema-property asks for. Only an Offer counts, an
// AggregateOffer only gives a product snippet, and the price and its currency count only when one Offer gives both.
function offerGaps({ fact, offers }) {
  const listed = offers.filter((offer) => !isAggregate(offer))
  const priced = listed.filter((offer) => offerPrices(offer).some((price) => price > 0))
  const gaps = fact.image ? [] : ['an image']
  if (listed.length === 0) return [...gaps, 'an Offer (an AggregateOffer only gives a product snippet)']
  if (priced.length === 0) gaps.push('a price above 0')
  if (priced.length > 0 && !priced.some(offerCurrency)) gaps.push('a priceCurrency in the Offer with the price')
  if (priced.length === 0 && !listed.some(offerCurrency)) gaps.push('a priceCurrency')
  return gaps
}

function offerIncomplete(product) {
  const gaps = offerGaps(product)
  if (gaps.length === 0) return []
  return [
    seoIssue({
      type: 'product-offer-incomplete',
      severity: 'warning',
      source: SOURCES.merchantListing,
      message: `Product markup has offers but lacks ${gaps.join(', ')}, so it cannot show as a merchant listing`,
      context: productContext(product)
    })
  ]
}

// The fields Google recommends for a merchant listing that the product does not give. Shipping and returns can also
// be on the Organization markup of another page, such as the home page, which a page check cannot see.
function missingDetails({ fact }) {
  const missing = []
  if (!fact.brand) missing.push('brand')
  if (!fact.gtin && !fact.mpn) missing.push('an identifier (gtin or mpn)')
  if (fact.offers.availability.length === 0) missing.push('availability')
  if (!fact.shipping) missing.push('shippingDetails')
  if (!fact.returnPolicy) missing.push('hasMerchantReturnPolicy')
  return missing
}

function detailsMissing(product) {
  const missing = missingDetails(product)
  if (missing.length === 0) return []
  return [
    seoIssue({
      type: 'product-details-missing',
      severity: 'info',
      source: SOURCES.merchantListing,
      message: `Product markup leaves out ${missing.join(', ')}, which Google recommends for merchant listings`,
      context: productContext(product)
    })
  ]
}

// The names the site goes by: its Organization or store, its WebSite and og:site_name.
function siteNames($, all) {
  const site = all.filter((node) => isOrganization(node) || typesOf(node).includes('WebSite'))
  return [...site.map((node) => textValue(node.name)), metaContent($, ogSelector('site_name'))].filter(Boolean)
}

// The brand of a store's own products is often the store, so this is only a hint. On Shopify the brand is the
// vendor, which is the store name until it is set. `names` are the names of the site.
function brandIsSite(names, product) {
  const brand = product.fact.brand
  if (!brand || !names.some((name) => sameName(name, brand))) return []
  return [
    seoIssue({
      type: 'product-brand-is-site',
      severity: 'info',
      source: SOURCES.merchantListing,
      message: `The Product brand "${brand}" is the name of the site, not of the maker`,
      context: `"brand": "${brand}"`
    })
  ]
}

const priceText = ({ lowPrice, highPrice }) => (lowPrice === highPrice ? `${lowPrice}` : `${lowPrice}-${highPrice}`)

// What two nodes of one product can disagree on. A value only one node gives is no conflict.
const COMPARED = [
  ['price', ({ fact }) => (fact.offers && fact.offers.lowPrice !== null ? priceText(fact.offers) : null)],
  ['currency', ({ fact }) => fact.offers?.priceCurrency ?? null],
  ['rating', ({ fact }) => (fact.rating ? `${fact.rating.value}` : null)]
]

// Nodes of one product that disagree, typically the theme's Product markup and the one a reviews app adds. Google
// picks one of them, so the price or rating shown may be the wrong one.
function conflicts(nodes) {
  if (nodes.length < 2) return []
  const differ = COMPARED.map(([field, read]) => [field, [...new Set(nodes.map(read).filter(Boolean))]]).filter(
    ([, values]) => values.length > 1
  )
  if (differ.length === 0) return []
  const name = nodes.map(({ fact }) => fact.name).find(Boolean)
  const what = differ.map(([field, values]) => `${field} (${values.join(' vs ')})`).join(', ')
  return [
    seoIssue({
      type: 'conflicting-product-data',
      severity: 'warning',
      source: SOURCES.structuredData,
      message: `${nodes.length} Product nodes for ${name ? `"${name}"` : 'one product'} disagree on ${what}`,
      context: productContext(nodes.find(({ fact }) => fact.name) ?? nodes[0])
    })
  ]
}

// Two nodes of one product with the same gaps give one issue.
function distinct(issues) {
  const seen = new Set()
  return issues.filter((issue) => {
    const key = `${issue.type}\n${issue.message}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

// Checks of the Product markup. Conflicts are looked for on any page, the other checks only run on a page about one
// product.
export function checkProducts($) {
  const all = pageObjects($)
  const groups = byProduct(products(all))
  const names = siteNames($, all)
  const single = soleProductNodes(groups).flatMap((product) => [
    ...offerIncomplete(product),
    ...detailsMissing(product),
    ...brandIsSite(names, product)
  ])
  return [...distinct(single), ...groups.flatMap(conflicts)]
}
