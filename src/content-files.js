// The --content folder: file names, writing as pages finish, replacing an earlier run's files at the end.
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { HEAD_LENGTH, writtenByPageaudit } from './markdown.js'
import { sameFile } from './output.js'

const MAX_NAME = 100
// The start of the name of the hidden folder in the --content folder that holds the files of an audit until it is done.
const STAGING = '.pageaudit-'
const SCREENSHOT_SUFFIX = /\.(?:desktop-)?(viewport|full)\.[^.]+$/i
const SCREENSHOT_IMAGE = /^(.+)\.(?:desktop-)?(viewport|full)\.(jpg|webp|png)$/i
const SCREENSHOT_SLOTS = {
  mobile: [
    ['viewport', 'viewport'],
    ['fullPage', 'full']
  ],
  desktop: [
    ['viewport', 'desktop-viewport'],
    ['fullPage', 'desktop-full']
  ]
}

// The slots of a page's screenshots, the same on every device.
const SLOTS = SCREENSHOT_SLOTS.mobile.map(([slot]) => slot)

const mdBase = (name) => name.slice(0, -3)
const imageBase = (name) => SCREENSHOT_IMAGE.exec(name)?.[1] ?? null

// The base a file in `existing` claims: a .md file or any .(desktop-)viewport.* / .(desktop-)full.* sibling, lowercased.
function takenBase(name) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.md')) return mdBase(lower)
  return SCREENSHOT_SUFFIX.test(lower) ? lower.replace(SCREENSHOT_SUFFIX, '') : null
}

// A file name from the host, path and query of a URL, such as web.dev_articles_inp for
// https://web.dev/articles/inp. Characters that are not safe in a file name become "_".
function baseName(url) {
  const { host, pathname, search } = new URL(url)
  const flat = `${host}${pathname}${search}`
    .replace(/[^A-Za-z0-9.-]+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, MAX_NAME)
  return flat || 'page'
}

// The --content file name of each URL, in input order, so the same input gives the same names. File systems that
// ignore case would put /A and /a in one file, so names are unique ignoring case: a clash gets -2, -3 and so on.
// `existing` holds the names of files already in the folder, lowercased, which are never used; a base also counts as
// taken when any of its .md, .viewport.* or .full.* names is in `existing`.
export function contentNames(urls, existing = new Set()) {
  const taken = new Set([...existing].map(takenBase).filter(Boolean))
  // The next number to try for each name, so many URLs with one name do not each count up from 2.
  const next = new Map()
  return new Map(
    urls.map((url) => {
      const base = baseName(url)
      let stem = base
      let n = next.get(base.toLowerCase()) ?? 2
      while (taken.has(stem.toLowerCase())) stem = `${base}-${n++}`
      next.set(base.toLowerCase(), n)
      taken.add(stem.toLowerCase())
      return [url, `${stem}.md`]
    })
  )
}

// True for a Markdown file an earlier run wrote. Only the start is read, a folder or unreadable file is not one.
async function earlierPage(path) {
  let file
  try {
    file = await open(path)
    const { bytesRead, buffer } = await file.read({ buffer: Buffer.alloc(HEAD_LENGTH), position: 0 })
    return writtenByPageaudit(buffer.toString('utf8', 0, bytesRead))
  } catch {
    return false
  } finally {
    await file?.close()
  }
}

// Makes the --content folder and a hidden staging folder in it for the files of this audit. They replace the
// Markdown files and owned screenshots an earlier run wrote only once the audit is done, so a run that fails or is
// stopped keeps those. Staging folders such a run left behind are removed. Every other file is left alone. Returns
// `existing`, the lowercased names of the other files, `earlier`, the names of the files an earlier run wrote, and
// `staging`, or `problem`, why the folder cannot be used.
export async function prepareContentFolder(dir) {
  try {
    await mkdir(dir, { recursive: true })
    const existing = new Set()
    const earlier = []
    const earlierBases = new Set()
    const rest = []
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.name.startsWith(STAGING) && entry.isDirectory()) await rm(path, { recursive: true, force: true })
      else if (entry.name.endsWith('.md') && (await earlierPage(path))) {
        earlier.push(entry.name)
        earlierBases.add(mdBase(entry.name).toLowerCase())
      } else rest.push(entry)
    }
    for (const entry of rest) {
      const base = entry.isFile() ? imageBase(entry.name) : null
      if (base && earlierBases.has(base.toLowerCase())) earlier.push(entry.name)
      else existing.add(entry.name.toLowerCase())
    }
    return { existing, earlier, staging: await mkdtemp(join(dir, STAGING)) }
  } catch (err) {
    return { problem: `Could not use ${dir} for --content: ${err.code ?? err.message}` }
  }
}

async function statEntry(path) {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

// Bases whose earlier .md file in `dir` is still one pageaudit wrote, checked before moving new files in.
async function validEarlierOwners(dir, earlier) {
  const owners = new Set()
  for (const name of earlier) {
    if (name.endsWith('.md') && (await earlierPage(join(dir, name)))) owners.add(mdBase(name).toLowerCase())
  }
  return owners
}

// True when `name` in `dir` does not exist yet or belongs to an earlier pageaudit run and may be replaced.
async function canReplace(dir, name, earlierSet, validOwners) {
  const path = join(dir, name)
  const stat = await statEntry(path)
  if (!stat) return true
  if (name.endsWith('.md')) return earlierPage(path)
  const base = imageBase(name)
  return stat.isFile() && Boolean(base) && earlierSet.has(name.toLowerCase()) && validOwners.has(base.toLowerCase())
}

function stagedNames(staged, stagedShots) {
  const names = [...staged.values()]
  for (const map of [stagedShots.mobile, stagedShots.desktop]) {
    for (const shots of map.values()) {
      for (const slot of SLOTS) if (shots[slot]) names.push(shots[slot])
    }
  }
  return names
}

async function moveShots(dir, staging, shots, movedNames) {
  if (!shots) return null
  const moved = { viewport: null, fullPage: null }
  for (const slot of SLOTS) {
    if (!shots[slot]) continue
    await rename(join(staging, shots[slot]), join(dir, shots[slot]))
    moved[slot] = join(dir, shots[slot])
    movedNames.push(shots[slot])
  }
  return moved.viewport || moved.fullPage ? moved : null
}

// Moves the staged files and screenshots into the folder, replacing an earlier run's files, then removes the earlier
// files no page replaced. A name taken during the audit by a file pageaudit did not write stops it before anything
// changes, as that file is never replaced. Returns the files and screenshots moved, by URL, and `problem`.
async function moveIn(dir, staging, staged, stagedShots, earlier) {
  const files = new Map()
  const screenshots = new Map()
  const desktopScreenshots = new Map()
  const earlierSet = new Set(earlier.map((name) => name.toLowerCase()))
  const validOwners = await validEarlierOwners(dir, earlier)
  for (const name of stagedNames(staged, stagedShots)) {
    if (!(await canReplace(dir, name, earlierSet, validOwners))) {
      return { files, screenshots, desktopScreenshots, problem: `Could not write ${join(dir, name)}: EEXIST` }
    }
  }
  const movedNames = []
  try {
    for (const [url, name] of staged) {
      await rename(join(staging, name), join(dir, name))
      files.set(url, join(dir, name))
      movedNames.push(name)
      const mobile = await moveShots(dir, staging, stagedShots.mobile.get(url), movedNames)
      if (mobile) screenshots.set(url, mobile)
      const desktop = await moveShots(dir, staging, stagedShots.desktop.get(url), movedNames)
      if (desktop) desktopScreenshots.set(url, desktop)
    }
  } catch (err) {
    return {
      files,
      screenshots,
      desktopScreenshots,
      problem: `Could not move the page content into ${dir}: ${err.code ?? err.message}`
    }
  }
  return {
    files,
    screenshots,
    desktopScreenshots,
    problem: await removeEarlier(dir, earlier, movedNames, validOwners)
  }
}

// Removes the files an earlier run wrote that no page of this audit replaced. Each is checked again, so a file that
// took the place of one during the audit stays, and on a file system that ignores case A.md is not removed when it
// is the a.md just moved in. Returns why one could not be removed, or undefined.
async function removeEarlier(dir, earlier, names, validOwners) {
  const moved = new Map([...names].map((name) => [name.toLowerCase(), join(dir, name)]))
  try {
    for (const name of earlier) {
      const path = join(dir, name)
      const twin = moved.get(name.toLowerCase())
      if (twin && sameFile(path, twin)) continue
      const removable = name.endsWith('.md')
        ? await earlierPage(path)
        : (await statEntry(path))?.isFile() && validOwners.has(imageBase(name)?.toLowerCase())
      if (removable) await rm(path, { force: true })
    }
    return undefined
  } catch (err) {
    return `Could not remove the files of the earlier run from ${dir}: ${err.code ?? err.message}`
  }
}

function countScreenshots(screenshots) {
  let total = 0
  for (const { viewport, fullPage } of screenshots.values()) {
    if (viewport) total++
    if (fullPage) total++
  }
  return total
}

function finishMessage(dir, { trouble, files, screenshots, desktopScreenshots, unconverted }) {
  const kept = trouble && !files.size ? [`No page content was written to ${dir}, the files in it were left alone`] : []
  const imageCount = countScreenshots(screenshots) + countScreenshots(desktopScreenshots)
  const counts = `${files.size} ${files.size === 1 ? 'file' : 'files'}${
    imageCount ? `, ${imageCount} ${imageCount === 1 ? 'screenshot' : 'screenshots'}` : ''
  }`
  return [trouble ?? `Page content written to ${dir} (${counts})`, ...kept, ...unconvertedLines(unconverted)].join('\n')
}

async function stageShots(base, shots, stageFile, device) {
  const written = { viewport: null, fullPage: null }
  for (const [slot, suffix] of SCREENSHOT_SLOTS[device]) {
    const shot = shots[slot]
    if (!shot) continue
    const name = `${base}.${suffix}.${shot.type}`
    if (!(await stageFile(name, shot.data))) break
    written[slot] = name
  }
  return written.viewport || written.fullPage ? written : null
}

// Writes the content of each page as it is audited into the staging folder, to the file contentNames() gave its
// URL, and drops it from the page, so the Markdown of a large audit is never all in memory. The last argument is
// what prepareContentFolder() returned. After a write fails no new one is started: the folder is the same for all of them.
export function contentWriter(dir, urls, { existing, earlier, staging }) {
  const names = contentNames(urls, existing)
  const staged = new Map()
  const stagedShots = { mobile: new Map(), desktop: new Map() }
  const unconverted = []
  let failure = null
  const stageFile = async (name, data) => {
    try {
      await writeFile(join(staging, name), data, { flag: 'wx' })
      return true
    } catch (err) {
      // Writes run side by side, so the first failure is kept whatever finishes after it.
      failure ??= `Could not write ${join(dir, name)}: ${err.code ?? err.message}`
      return false
    }
  }
  return {
    async write(page) {
      const { content } = page
      delete page.content
      // A page that returned no HTML has no content, one the Markdown failed on has null.
      if (content === null) unconverted.push(page.url)
      if (typeof content !== 'string' || failure) return
      const name = names.get(page.url)
      if (await stageFile(name, content)) staged.set(page.url, name)
    },
    // Stages the Lighthouse screenshots of a page whose .md file was staged, so every image has an owner.
    async writeScreenshots(url, shots, device = 'mobile') {
      const mdName = staged.get(url)
      if (!mdName || !shots || failure) return
      const written = await stageShots(mdBase(mdName), shots, stageFile, device)
      if (written) stagedShots[device].set(url, written)
    },
    // Called once the audit is done: moves the files into the folder, unless a write failed, and removes the staging
    // folder. Returns what happened, to print, whether every file was written, and the files and screenshots by URL.
    async finish() {
      const { files, screenshots, desktopScreenshots, problem } = failure
        ? { files: new Map(), screenshots: new Map(), desktopScreenshots: new Map() }
        : await moveIn(dir, staging, staged, stagedShots, earlier)
      // A staging folder left behind is removed by the next run, so this never stops the report.
      await rm(staging, { recursive: true, force: true }).catch(() => {})
      const trouble = failure ?? problem
      return {
        message: finishMessage(dir, { trouble, files, screenshots, desktopScreenshots, unconverted }),
        ok: !trouble,
        files,
        screenshots,
        desktopScreenshots
      }
    }
  }
}

const MAX_LISTED = 5

// Pages whose content could not be turned into Markdown, a bug in pageaudit: their checks are in the report, only the
// file is missing.
function unconvertedLines(urls) {
  if (!urls.length) return []
  const more = urls.length > MAX_LISTED ? [`and ${urls.length - MAX_LISTED} more`] : []
  return [
    `The content of ${urls.length} ${urls.length === 1 ? 'page' : 'pages'} could not be converted to Markdown:`,
    ...urls.slice(0, MAX_LISTED),
    ...more
  ]
}
