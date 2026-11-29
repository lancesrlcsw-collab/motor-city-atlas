// Player headlines beyond ESPN's own tagging. ESPN only attaches a story to a player when he is
// its subject, so most of the roster goes months without one. Two additions close the gap:
//  - stories in ESPN's team feed that name the player;
//  - a per-player news search feed (Google News RSS), which surfaces local and national
//    coverage. Only the headline, outlet, date and link are kept; the link goes to the outlet.
import fs from 'node:fs/promises'
import { download, pool } from './lib/http.mjs'

const DAYS = 30
// A name search returns everything from wire reporting to content farms, so only outlets on this
// list are kept: the team's local press, national sports desks and the established Lions sites.
const OUTLETS = /detroit free press|freep|the detroit news|detroit news|mlive|pride of detroit|detroit lions|detroitlions|lions wire|sidelion report|espn|nfl\.com|^nfl$|yahoo sports|sports illustrated|si\.com|cbs sports|nbc sports|pro football talk|fox sports|the athletic|new york times|usa today|associated press|ap news|bleacher report|sporting news|a to z sports|woodward sports|audacy|97\.1|wxyz|clickondetroit|wdiv|fox 2 detroit|wjbk|cbs detroit|cbs news|pro football rumors|247sports|on3|the ringer|the washington post/i
const SKIP_TITLE = /\b(odds|prop bets?|player props?|parlay|betting|sportsbook|promo code|fantasy (football )?(start|sit|rankings?))\b/i

const decode = (s) => s
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .trim()
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decode(m[1]) : null }

/** Lower-case letters only, so "D.J. Reed", "DJ Reed" and "Amon-Ra St. Brown" compare equal across outlets. */
export const plain = (s) => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim()

/**
 * True when the text gives the player's full name. A surname alone is not enough: "Campbell"
 * is usually the head coach, and several surnames are shared across the roster.
 */
export function mentions(text, player) {
  const t = ` ${plain(text)} `
  const full = plain(player.name)
  return t.includes(` ${full} `) || t.replace(/ /g, '').includes(full.replace(/ /g, ''))
}

function parse(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, item]) => {
    const source = tag(item, 'source')
    let headline = tag(item, 'title') || ''
    // The feed appends " - Outlet" to every title.
    if (source && headline.endsWith(` - ${source}`)) headline = headline.slice(0, -(source.length + 3))
    const date = new Date(tag(item, 'pubDate') || '')
    return { headline, description: null, published: Number.isNaN(date.getTime()) ? null : date.toISOString(), url: tag(item, 'link'), type: 'Search', byline: null, source: source || 'News' }
  })
}

/** Returns { [playerId]: NewsItem[] }, newest first. A feed that fails leaves that player without search results. */
export async function loadPlayerNews(players) {
  const cutoff = Date.now() - DAYS * 864e5
  const out = {}
  await pool(players, 3, async (p) => {
    try {
      const q = encodeURIComponent(`"${p.name}" Lions when:${DAYS}d`)
      const file = await download(`https://news.google.com/rss/search?q=${q}&hl=en-US&gl=US&ceid=US:en`, { ttlHours: 3 })
      if (!file) return
      const seen = new Set(); const perSource = new Map()
      out[p.id] = parse(await fs.readFile(file, 'utf8'))
        .filter((n) => n.url && n.headline && n.published && new Date(n.published).getTime() >= cutoff)
        .filter((n) => OUTLETS.test(n.source) && !SKIP_TITLE.test(n.headline) && n.headline.length <= 160)
        .filter((n) => mentions(n.headline, p))
        .sort((a, b) => b.published.localeCompare(a.published))
        .filter((n) => { const k = plain(n.headline).slice(0, 60); if (seen.has(k)) return false; seen.add(k); return true })
        // Syndication makes one outlet dominate a search; keep the list varied.
        .filter((n) => { const c = (perSource.get(n.source) || 0) + 1; perSource.set(n.source, c); return c <= 3 })
        .slice(0, 8)
    } catch (err) {
      out[p.id] = []
    }
  })
  return out
}

/** One list per player: ESPN's tagged stories, team-feed stories that name him, then search results. */
export function mergeNews(player, tagged, teamNews, searched) {
  const fromTeam = teamNews.filter((n) => mentions(`${n.headline} ${n.description || ''}`, player)).map(({ focused, ...n }) => n)
  const seenUrl = new Set(); const seenTitle = new Set()
  return [...tagged, ...fromTeam, ...searched]
    .filter((n) => n.url && n.headline)
    .sort((a, b) => (b.published || '').localeCompare(a.published || ''))
    .filter((n) => {
      const k = plain(n.headline).slice(0, 60)
      if (seenUrl.has(n.url) || seenTitle.has(k)) return false
      seenUrl.add(n.url); seenTitle.add(k); return true
    })
    .slice(0, 14)
}
