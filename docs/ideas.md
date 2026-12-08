# Ideas

Ideas for giving AI models better SEO and usability data from pageaudit, with what each is worth and where it stands. Most come from a review of what a model still cannot see in pageaudit's output. Open ideas are not promises; each one gets its own plan before any code.

pageaudit is mostly used on small sites (tens of pages). That makes some ideas worth less than they would be on a large site: a model can read every `--content` file itself, and small sites rarely have field data.

## Open

| Idea | Why | Cost | Notes |
| --- | --- | --- | --- |
| Desktop Lighthouse | `src/lighthouse.js` runs only Lighthouse's mobile default. Layout, navigation and the LCP element often differ on desktop, and the `--content` screenshots are phone-sized only. | Medium | Something like `--lighthouse-device mobile\|desktop\|both`. Running both doubles Lighthouse time and changes the shape of the `lighthouse` block, so plan the report shape first. |
| Before/after report diff | Lets a model or CI check which issues a change fixed, which are new and how scores moved. | Small to medium | Issue `id`s are already stable between runs (`src/issue-id.js`), so a diff of two `report.json` files can match issues by id. |
| Richer web UI brief | "Copy for Claude" and `/check/:id.md` (`src/web/brief.js`) only list the facts table. CLI users can hand a model the full page text with `--content`; web UI users cannot. | Small to medium | Add the page's main text to the brief. A blind test showed full page text beats facts for content advice. `src/api/audit-page.js` runs neither Lighthouse nor content extraction today. |
| `--header` / cookies | Audit staging sites behind Basic Auth or a login. | Small | The server already refuses credentials in URLs on purpose. Keep headers out of the report and any stored audit. |

## Maybe later

| Idea | Why it waits |
| --- | --- |
| Internal link graph | Narrowed version: link records with anchor text and `rel` per link, inbound totals per page, one weak-linking issue behind the same completeness gate as orphan pages, and the full link list as an opt-in file. On small sites a model can read every content file, so it matters less. |
| Near-duplicate content | Near-duplicate main text and overlapping titles or h1s across pages (cannibalization). More useful on large sites. |
| Bounded crawl (`--crawl`, `--depth`) | Audits sites without a sitemap and finds linked pages the sitemap misses. The largest item here; worth it once sites without a sitemap actually come up. |
| Product offer facts | Price, availability, shipping and returns from structured data. Only matters for web shops, and the AI checkout features that use them are not available everywhere yet. |
| Form summaries | Which forms a page has, how many fields, and whether `autocomplete` and input types are set. Plausible for conversion advice, but test it blind first (a model with and without the facts) before building it. |
| Search Console data | Queries, impressions, CTR and index status per page would be the most valuable data of all, but needs Search Console access. Test blind before building. |
| `<img role="button" alt="">` as an error | The image checks report it only as `empty-alt` (info). A clickable image with no name should be an error, but the pattern is rare. |

## Dropped

| Idea | Why |
| --- | --- |
| CrUX field data | Small sites mostly have no CrUX data, often not even for the origin. PageSpeed Insights covers the rare site that has it. |
| Rendered vs raw HTML diff | The `client-side-rendered` check covers the main risk. Revisit only for sites built in the browser. |
| MCP server | Claude Code can already run the CLI and read the files it writes, so MCP adds little. Only clients with no shell would gain. |
| More structured data types with required fields | `facts.jsonLd` already gives the model the full JSON-LD to judge. Google requires few fields for Article and Organization and has retired several rich result types. |
| Static lazy-loaded hero / missing `srcset` checks | Finding the first-screen image from static HTML is guesswork. Lighthouse measures it properly (`lcp-lazy-loaded`, `uses-responsive-images`). |
| Separate TTFB / HTML size facts | One fetch gives a noisy TTFB, and Lighthouse already reports server response time. |
| llms.txt check, fetching with AI user agents, citability scores | Google ignores llms.txt, and the rest would be guesses dressed up as rules. |

## Done

- Lighthouse screenshots in `--content`, `button-no-name`, `preview-image-not-absolute` and `missing-favicon` (#124).
- AI search readiness: AI crawler access in robots.txt, snippet controls, JSON-LD, date and author facts (#67-#70).
- `--content` page text (#57) and `--digest` (#55).
