# Comparing two reports (`pageaudit diff`)

`pageaudit diff` compares two saved JSON reports (`before.json` and `after.json`) and lists which issues were fixed, which are new, which changed, which could not be re-checked, which were not checked before and how Lighthouse scores moved. It reads only the two files and sends no network requests.

```sh
node bin/pageaudit.js diff before.json after.json
node bin/pageaudit.js diff before.json after.json --json --out diff.json
node bin/pageaudit.js diff before.json after.json --html diff.html --client "Acme Oy" --logo logo.svg
```

## Options

| Option | Default | Meaning |
| --- | --- | --- |
| `--fail-on <level>` | `error` | Exit 1 on any new `error` (default) or on any new `warning` or error. |
| `--out <path>` | | Write the JSON diff to a file. Exits 2 if the file cannot be written. |
| `--html <path>` | | Write a self-contained "What changed" HTML report for customers. |
| `--title <text>` | `What changed` | Report title in the HTML diff. Requires `--html`. |
| `--client <name>` | | Client name shown in the HTML diff. Requires `--html`. |
| `--logo <file>` | | Logo for the HTML diff (`png`, `jpg`, `gif`, `webp` or `svg`, up to 512 KB). Requires `--html`. |
| `--json` | | Print the JSON diff to stdout. Also the default when stdout is not a TTY. |
| `--no-json` | | Print the terminal diff even when stdout is not a TTY, for example piped into `less -R`. |
| `-h`, `--help` | | Show help and options. |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | No `new` issues at the `--fail-on` level (existing unchanged issues, issues in `notCheckedBefore` and score changes never fail the run; when `before` hit the link-check cap, unmatched link issues go to `notCheckedBefore` and never fail the run). |
| 1 | At least one `new` error, or at least one `new` warning with `--fail-on warning`. Only `new` counts. |
| 2 | Usage error, unreadable or invalid JSON report, unsupported `schemaVersion`, malformed `generatedAt`, `summary`, pages, issues, `coverage` or Lighthouse blocks, bad output path or unreadable `--logo`. |

Lighthouse scores are lab data and vary between runs, so score moves are reported without affecting the exit code.

## How issues are matched

1. **Pages** are paired by normalized URL without a trailing slash (`/x` and `/x/` are one page). Pages present in only one report are listed under `pages.added` and `pages.removed`.
2. **Matching (three linear passes):** issues are paired in report order using a fallback key of `pageKey(url) + type + (html ?? context)` for page issues (with mobile and desktop Lighthouse issues kept apart by device), `type` alone for singleton site types (`orphan-page`), and `type + context` for all other site issues:
   - **Pass 1:** both `id` and fallback key match.
   - **Pass 2:** fallback key matches. This avoids false fixed/new pairs (and mispairing shifted elements) when an element inserted earlier shifts `nth-of-type` selectors, when a duplicate title gains a page, or when the orphan count changes.
   - **Pass 3:** `id` matches. This pairs the same element whose text changed, such as a `long-title`.
   Any matched pair whose `severity` or `message` differs (or whose count/pages changed for `orphan-page`) goes in `changed`; otherwise it counts as `unchanged`. Any id that shifted is recorded in `moved` as `{ beforeId, afterId }` (and on `changed` entries when changed).
3. **Left over in `after`:** listed in `new`, unless the check did not run in `before`, in which case it goes in `notCheckedBefore` with a `reason`:
   - `page not audited` when the page is missing from `before`, or none of the audited pages listed by a site issue were in `before`;
   - `page checks did not run` when the `before` page has `facts: null` (fetch failed, error status, not HTML or check failed), or none of the audited pages listed by a site issue had page checks run in `before`, except for Lighthouse issues;
   - `Lighthouse did not run` when a Lighthouse issue's device (`mobile` or `desktop`) has no Lighthouse block on the `before` page;
   - `sitemap setting changed` when a sitemap issue appears and only one of the two reports used `--sitemap`;
   - `links not checked` when a link check issue (`broken-link`, `link-target-unreachable`, `link-to-redirect`, `link-to-non-canonical`, `orphan-page`) appears and `before.coverage` does not show `checkLinks`;
   - `not every link checked` when a link check issue appears and `before.coverage.links.unchecked > 0` (targets past the cap, so unmatched link issues do not count as `new` or fail the run);
   - the `coverage.notRun` reason when `orphan-page` is listed in `before.coverage.notRun`.
4. **Left over in `before`:** listed in `fixed`, unless the check did not run in `after`, in which case it goes in `notRechecked` with a `reason`:
   - `page not audited` when the page (or a page listed by a site issue) is missing from `after`;
   - `page checks did not run` when the `after` page (or any page listed by a site issue) has `facts: null` (fetch failed, error status, not HTML or check failed), except for Lighthouse issues;
   - `Lighthouse did not run` when a Lighthouse issue's device (`mobile` or `desktop`) has no Lighthouse block on the `after` page;
   - `sitemap setting changed` when a sitemap issue is gone and only one of the two reports used `--sitemap`;
   - `links not checked` when a link check issue (`broken-link`, `link-target-unreachable`, `link-to-redirect`, `link-to-non-canonical`, `orphan-page`) is gone and `after.coverage` does not show `checkLinks`;
   - `not every link checked` when a link check issue is gone and `after.coverage.links.unchecked > 0` (targets past the cap);
   - the `coverage.notRun` reason when `orphan-page` is listed in `after.coverage.notRun`.

Lighthouse score averages (`scores.average` and `scores.desktopAverage`) cover only shared pages where both reports ran Lighthouse for that device, so adding or removing pages or running Lighthouse on different pages does not shift the average.

## Output

In a terminal, `pageaudit diff` prints a one-line headline (`3 fixed, 1 new, 2 changed, 4 not re-checked`, plus `, 2 not checked before` when non-zero), followed by **New**, **Fixed**, **Changed**, **Not re-checked** (grouped by reason), **Not checked before** (grouped by reason), **Pages** added/removed, and **Scores** (only rows that moved), sized to 80-114 columns.

With `--html`, it writes a self-contained "What changed" HTML document using the same styles, light/dark mode, print support and plain-language advice as the audit HTML report, including before/after score rings, grouped new/fixed/changed problems behind **Show where**, per-page score changes and **Not re-checked** and **Not checked before** notes so missing checks are never mistaken for fixes or new problems.

The JSON shape is described in [`schema/diff.schema.json`](../schema/diff.schema.json) (`diffVersion: 2`). Unchanged issues are counted under `counts.unchanged` and not listed to keep the file small. `rules` explains each issue type present in `fixed`, `new` and `changed`.
