# pageaudit

> **Note:** This project is my testing ground for agentic coding. It was planned and built together with an AI coding agent (Claude Code), from plans written in chat (in `docs/`, starting with `docs/seo-harness-plan.md`) through implementation, tests and git workflow. Treat it as an experiment, not a polished product.

A Node.js CLI for auditing pages from URLs, URL files or sitemaps. It checks static HTML and HTTP responses for SEO, accessibility and site health issues, including metadata, headings, images, structured data, product markup, canonical and hreflang links, security headers and indexing controls. It also reports duplicate content signals across pages and how `robots.txt` treats search and AI crawlers. Lighthouse performance audits and internal link checks are opt-in.

Run it with no arguments for an interactive setup, or pass options for scripts and CI. Results are available as a terminal report, a self-contained HTML report for customers, JSON, a compact digest and page content as Markdown for review by a person or an AI coding agent.

## Usage

Requires Node 26 (see `.nvmrc`).

```sh
npm install
node bin/pageaudit.js                                           # asks what to audit, shows the command
node bin/pageaudit.js https://example.com                       # one page
node bin/pageaudit.js https://a.com/x https://a.com/y           # several pages
node bin/pageaudit.js --urls-file urls.txt                      # one URL per line, # for comments
cat urls.txt | node bin/pageaudit.js --urls-file -              # the same list from stdin
node bin/pageaudit.js --sitemap https://example.com/sitemap.xml
node bin/pageaudit.js https://example.com --json                # raw JSON report
node bin/pageaudit.js https://example.com --lighthouse          # also run Lighthouse (needs Chrome)
node bin/pageaudit.js --sitemap https://example.com/sitemap.xml \
  --lighthouse-page https://example.com/ --lighthouse-page https://example.com/products/a   # full Lighthouse detail on key pages only
node bin/pageaudit.js diff before.json after.json               # compare two saved JSON reports
npm test
```

The `pageaudit` bin is declared in `package.json`, so `npm link` makes it available as `pageaudit`.

When run with no arguments in a terminal, `pageaudit` asks what to audit (page URLs, a sitemap or a URL file), which extra checks to run and which report files to write, suggesting names such as `example.com-2026-10-26-1430.html` (Enter accepts a suggestion; Tab inserts it for editing). It then prints the audit as a command you can paste into a script and asks whether to run it now. Pressing Ctrl+C or Esc exits 130. Without a TTY or in a dumb terminal (such as in scripts and CI), running with no arguments is a usage error.

### Inputs

Positional URL arguments, `--urls-file`, `--sitemap` and `--lighthouse-page` can be combined, and the last three can be repeated. URLs are merged in that order and deduplicated, ignoring hostname case, `#` fragments and trailing slashes. Inputs that are not `http` or `https` URLs are skipped with the reason and source location (such as `urls.txt:8`), while an unreadable URL file or unreachable sitemap exits 2. Sitemap indexes are followed one level deep, gzipped sitemaps are supported and sitemaps over 50 MB uncompressed are reported as `sitemap-too-large` (as Google rejects them). Pages are not discovered by following links.

### Options

| Option                         | Default  | Meaning                                                                                                                                                                                                                             |
| ------------------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--urls-file <path>`           |          | Read URLs from a file, one per line. `#` starts a comment at the start of a line or after whitespace. A URL can be followed by `lighthouse`. `-` reads stdin.                                                                       |
| `--sitemap <url>`              |          | Read URLs from a sitemap or sitemap index.                                                                                                                                                                                          |
| `--limit <n>`                  | all      | Audit at most `n` pages.                                                                                                                                                                                                            |
| `--concurrency <n>`            | 3        | Maximum pages fetched concurrently.                                                                                                                                                                                                 |
| `--delay <ms>`                 | 200      | Minimum delay between requests to the same host across the entire run (sitemaps, pages, redirect hops, `robots.txt` and link checks). Also spaces the start of each Lighthouse run, but not the requests Chrome makes inside a run. |
| `--check-links`                | off      | Check where internal links on audited pages lead: broken links, redirects, unreachable targets, links to non-canonical URLs and, when auditing a full `--sitemap`, orphan pages that no other page links to.                        |
| `--fail-on <level>`            | `error`  | Set to `warning` to fail the run on warnings as well as errors (useful in CI).                                                                                                                                                      |
| `--lighthouse`                 | off      | Run Lighthouse on every page that returns HTML. Requires a local Chrome or Chromium installation. See below.                                                                                                                        |
| `--lighthouse-page <url>`      |          | Run Lighthouse with full detail on this page (can be repeated). Adds the page to the audit if missing and `--limit` never drops it. Appending `lighthouse` to a URL in `--urls-file` does the same. See below.                      |
| `--lighthouse-runs <n>`        | 1        | Run Lighthouse `n` times per page (1 to 9) and keep the median run, since single runs vary. See below.                                                                                                                              |
| `--lighthouse-device <device>` | `mobile` | Emulate `mobile`, `desktop` or `both` when Lighthouse runs. See below.                                                                                                                                                              |
| `--out <path>`                 |          | Write the JSON report to a file (for example, to hand to Claude). Exits 2 if the file cannot be written.                                                                                                                            |
| `--digest <path>`              |          | Write a compact summary of the JSON report for Claude to read first on large audits. See "Using the output with Claude". Exits 2 if the file cannot be written.                                                                     |
| `--content <dir>`              |          | Write the main content of each page as Markdown, one file per page, for reviewing page copy. See "Using the output with Claude". Exits 2 if files cannot be written.                                                                |
| `--html <path>`                |          | Write a self-contained HTML report for customers. See below.                                                                                                                                                                        |
| `--title <text>`               |          | Report title in the HTML report (default `Website audit`). Requires `--html`.                                                                                                                                                       |
| `--client <name>`              |          | Client name in the HTML report. Requires `--html`.                                                                                                                                                                                  |
| `--logo <file>`                |          | Logo for the HTML report (`png`, `jpg`, `gif`, `webp` or `svg`, up to 512 KB). Requires `--html`.                                                                                                                                   |
| `--json`                       |          | Print the JSON report to stdout. Also the default when stdout is not a TTY.                                                                                                                                                         |
| `--no-json`                    |          | Print the terminal report even when stdout is not a TTY, for example piped into `less -R`.                                                                                                                                          |
| `-h`, `--help`                 |          | Show help and options.                                                                                                                                                                                                              |

Each request has a 15 s timeout (covering redirects and the response body), follows up to 10 redirects and sends `User-Agent: pageaudit/<version> (+https://github.com/rhesusminus/pageaudit)`. Because Googlebot sends no `Accept-Language` header, pageaudit sends an empty one: Node's `fetch` would otherwise send `*`, which causes some sites to redirect to an arbitrary translation.

### Output

In a terminal, the report shows a summary table of every page (worst first), the issues for each affected page (along with Lighthouse results when run), a `Site` section for cross-page issues, a `Not checked` section for requested checks that could not run and a final summary line such as `40 pages, 6 errors, 19 warnings, 3 infos`. Progress updates and written file paths go to stderr so `--json` output on stdout stays clean. Each report file is written beside its target and atomically renamed into place, leaving any previous report intact if a write fails.

### Exit codes

| Code | Meaning                                                                      |
| ---- | ---------------------------------------------------------------------------- |
| 0    | No errors (warnings and infos are allowed unless `--fail-on warning` is set) |
| 1    | At least one error, or at least one warning with `--fail-on warning`         |
| 2    | Usage error, unreadable input, unwritable output path or no URLs to audit    |
| 130  | Interactive setup cancelled (Ctrl+C or Esc)                                  |

A page that cannot be fetched or returns an error status is recorded as an error on that page (exit 1), rather than aborting the run. A readable sitemap that lists no URLs to audit is still validated, so that run exits 0 or 1. An unreadable input is a URL file, sitemap or `--logo` file that cannot be read.

Invalid output paths fail fast with exit 2 before any page is fetched: a directory or missing parent directory for `--out`, `--digest` or `--html`, an existing file for `--content`, or two outputs pointing to the same path. Any write failure at the end of the audit also exits 2.

See [docs/cli.md](docs/cli.md) for full details on interactive prompts, inputs, output, exit codes and the HTML report, and [docs/diff.md](docs/diff.md) for comparing two saved reports with `pageaudit diff`.

### HTML report

`--html report.html` writes a customer-ready report as a single self-contained file with inline CSS and no external network requests, so it can be emailed, opened offline or printed to PDF. It reads fine without JavaScript; a small inline script expands collapsed sections when printing (in a viewer without JavaScript, open them manually before printing). It respects the system light/dark color scheme and adapts down to phone widths.

```sh
node bin/pageaudit.js --sitemap https://example.com/sitemap.xml --limit 20 --lighthouse \
  --html report.html --title "Website audit" --client "Acme Oy" --logo logo.svg
```

The report opens with a cover, a one-sentence verdict and average scores whenever Lighthouse ran, followed by a ranked **What to fix** list in plain language (what is wrong, why it matters and how to fix it), a per-page breakdown and a note on methodology. Evidence such as the offending element and its markup sits in collapsed sections. Severity is conveyed with both text and shape - never color alone - and all text from audited sites is escaped.

### Using the output with Claude

The JSON report is structured for both humans and LLMs. Write it to a file and ask Claude Code to review it:

```sh
node bin/pageaudit.js --sitemap https://example.com/sitemap.xml --limit 20 --lighthouse --out report.json
```

Then prompt: "read report.json and summarize the SEO and usability problems, most important first". Each issue states what was found and where, links to the documentation behind the rule and references a shared `rules` block explaining each issue type once. Each page also includes `facts` describing what is on the page, so recommendations can quote the actual title or headings.

- On large audits, add `--digest report.digest.json`: a compact summary grouped by problem rather than by page, letting Claude scan the big picture first and look up details in the full report.
- To evaluate page copy, add `--content content`: extracts the main content of each page as Markdown, one file per page.

The report schema lives in [schema/report.schema.json](schema/report.schema.json), and [docs/report.md](docs/report.md) documents every field, the digest format and the content files.

### Lighthouse

`--lighthouse` runs [Lighthouse](https://github.com/GoogleChrome/lighthouse) in headless Chrome on each page that returns HTML, one page at a time, so expect several seconds per page. Each page receives its category scores, core metrics and up to 10 worst failing audits; slow metrics and low scores become `info` or `warning` issues (never errors). Pass `--lighthouse-device desktop` to audit desktop instead of mobile, or `--lighthouse-device both` for both. To keep reports focused, select key pages with `--lighthouse-page` or append `lighthouse` to a URL in a URL file - when combined with `--lighthouse`, the remaining pages receive only a short summary. Lab numbers vary between runs, so use `--lighthouse-runs 3` before failing a build on them. See [docs/lighthouse.md](docs/lighthouse.md).

## Checks

Rules follow what Google and the W3C actually specify rather than SEO folklore, so severities stay conservative where Google does not impose a requirement. Each issue has a `severity` (`error`, `warning` or `info`), a `category` (`seo`, `accessibility`, `performance` or `best-practice`) and a `source` link to its supporting documentation. Only errors fail the run unless `--fail-on warning` is set.

- **Page checks:** images and alt text, form labels, link names, headings, title, description and canonical tags, double-escaped text, social preview tags, indexing controls (`noindex`, snippet limits, Bing's Copilot directives), hreflang, JSON-LD and Product markup, URL hygiene, mixed content, page size and HTTP responses.
- **Site checks:** duplicate titles, descriptions and `h1`s, canonicals and hreflang pairs across pages, `robots.txt` (pages blocked from Googlebot or AI search crawlers), sitemap entries and files, and security and compression headers.
- **With `--check-links`:** broken internal links, links to redirects or non-canonical URLs, and orphan pages.

[docs/checks.md](docs/checks.md) lists every rule, its severity and its source documentation. [docs/ideas.md](docs/ideas.md) lists ideas for later and the ones dropped, with the reasons.

## Web server

`npm start` serves a web UI for checking one page at a time alongside an HTTP API (`POST /audits`, `GET /audits/:id`, `DELETE /audits/:id`) on `localhost:8080`. Audits are queued, stored in `database.db` and run with the site checks that apply to a single page. Results, including the page's main text, can be copied as Markdown for Claude or read directly at `/check/:id.md`. By default, the server only fetches public addresses; set `ALLOW_PRIVATE_DESTINATIONS=1` to audit local sites, and only enable this on a server you run for yourself. See [docs/server.md](docs/server.md).

## Limitations and out of scope

- Only the raw HTML from the initial fetch is inspected (via Cheerio, with no JavaScript execution), so client-side rendered content is not seen. Framework bindings show that a value will be populated, not what it contains, so bound `alt` or link text is not checked. Supporting rendered pages would require swapping `fetchPage` for a headless browser.
- Pages are only discovered from arguments, URL files and sitemaps. `--check-links` checks where internal links lead, but does not audit the discovered target pages.
- `robots.txt` is read only to report blocked pages (`blocked-by-robots`, `ai-search-blocked`) and AI crawler rules (`origins`); it is not obeyed, so disallowed pages are still audited.
- Not included: LLM API calls, config files or plugins. Lighthouse is opt-in, and static checks still inspect raw HTML only. Reports are meant to be handed to a human or an LLM afterwards for judgment calls.

## Development

`npm test` runs the test suite (`node:test`, no network access), `npm run lint` runs Biome and `npm run typecheck` runs `tsc`. Work goes through pull requests from `feat/*`, `fix/*`, `docs/*`, `refactor/*`, `test/*`, `chore/*` or `ci/*` branches. See [docs/development.md](docs/development.md) for the code layout, pipeline and test setup.
