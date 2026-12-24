// tools/web.ts — 可插拔 Web 搜索（Tavily / Brave / z-ai）与网页正文抽取
import { tryGetZai } from '../llm'
import { resolveWebSearchConfig } from '../llm-config'
import { decodeEntities } from '../util'
import { FETCH_TIMEOUT_MS, UA, fetchWithRetry } from './http'

const TAVILY_API = 'https://api.tavily.com'
const BRAVE_SEARCH_API = 'https://api.search.brave.com/res/v1/web/search'

type WebSearchItem = { title: string; url: string; snippet: string; host: string; date: string }

function hostOf(u: string): string {
  try {
    return new URL(u).hostname
  } catch {
    return ''
  }
}

async function searchViaTavily(apiKey: string, query: string, num: number, recencyDays?: number): Promise<WebSearchItem[]> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const body: Record<string, unknown> = {
      api_key: apiKey,
      query,
      max_results: num,
      search_depth: 'basic',
      include_answer: false,
    }
    if (recencyDays && recencyDays > 0) body.days = Math.min(Math.round(recencyDays), 365)
    const resp = await fetch(`${TAVILY_API}/search`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    })
    if (!resp.ok) throw new Error(`Tavily HTTP ${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
    const json: any = await resp.json()
    return (json?.results || []).map((it: any) => ({
      title: String(it?.title || ''),
      url: String(it?.url || ''),
      snippet: String(it?.content || '').slice(0, 500),
      host: hostOf(String(it?.url || '')),
      date: String(it?.published_date || ''),
    }))
  } finally {
    clearTimeout(timer)
  }
}

async function searchViaBrave(apiKey: string, query: string, num: number, recencyDays?: number): Promise<WebSearchItem[]> {
  const params = new URLSearchParams({ q: query, count: String(num) })
  if (recencyDays && recencyDays > 0) {
    if (recencyDays <= 1) params.set('freshness', 'pd')
    else if (recencyDays <= 7) params.set('freshness', 'pw')
    else if (recencyDays <= 31) params.set('freshness', 'pm')
    else params.set('freshness', 'py')
  }
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    const resp = await fetch(`${BRAVE_SEARCH_API}?${params.toString()}`, {
      headers: {
        Accept: 'application/json',
        'X-Subscription-Token': apiKey,
        'User-Agent': UA,
      },
      signal: ctrl.signal,
    })
    if (!resp.ok) throw new Error(`Brave HTTP ${resp.status}: ${(await resp.text().catch(() => '')).slice(0, 200)}`)
    const json: any = await resp.json()
    const list = json?.web?.results || []
    return list.map((it: any) => ({
      title: String(it?.title || ''),
      url: String(it?.url || ''),
      snippet: String(it?.description || '').slice(0, 500),
      host: hostOf(String(it?.url || '')),
      date: String(it?.page_age || it?.age || ''),
    }))
  } finally {
    clearTimeout(timer)
  }
}

/** 可插拔 Web 搜索：支持 Tavily → Brave → z-ai SDK 自动降级 */
export async function webSearch(args: { query: string; num?: number; recency_days?: number }) {
  const query = String(args.query || '').trim()
  if (!query) return { error: '缺少 query 参数' }
  const num = Math.min(Math.max(Number(args.num) || 8, 1), 10)
  const recency = args.recency_days ? Number(args.recency_days) : undefined
  const cfg = resolveWebSearchConfig()
  const errors: string[] = []

  const order: Array<'tavily' | 'brave' | 'zai'> =
    cfg.provider === 'auto' ? ['tavily', 'brave', 'zai'] : [cfg.provider]

  for (const backend of order) {
    if (backend === 'tavily') {
      if (!cfg.tavilyApiKey) {
        if (cfg.provider === 'tavily') return { error: '已指定 Tavily 搜索，但未配置 TAVILY_API_KEY' }
        continue
      }
      try {
        const results = await searchViaTavily(cfg.tavilyApiKey, query, num, recency)
        return { backend: 'tavily', results }
      } catch (e) {
        errors.push(`tavily: ${e instanceof Error ? e.message : String(e)}`)
      }
    } else if (backend === 'brave') {
      if (!cfg.braveApiKey) {
        if (cfg.provider === 'brave') return { error: '已指定 Brave 搜索，但未配置 BRAVE_API_KEY' }
        continue
      }
      try {
        const results = await searchViaBrave(cfg.braveApiKey, query, num, recency)
        return { backend: 'brave', results }
      } catch (e) {
        errors.push(`brave: ${e instanceof Error ? e.message : String(e)}`)
      }
    } else if (backend === 'zai') {
      const z = await tryGetZai()
      if (!z) {
        if (cfg.provider === 'zai') return { error: '当前环境不可用 z-ai-web-dev-sdk' }
        continue
      }
      try {
        const items = await z.functions.invoke('web_search', {
          query,
          num,
          ...(recency ? { recency_days: recency } : {}),
        })
        const results = (items || []).map((it: any) => ({
          title: it?.name || '',
          url: it?.url || '',
          snippet: String(it?.snippet || '').slice(0, 500),
          host: it?.host_name || hostOf(String(it?.url || '')),
          date: it?.date || '',
        }))
        return { backend: 'zai', results }
      } catch (e) {
        errors.push(`zai: ${e instanceof Error ? e.message : String(e)}`)
      }
    }
  }

  return {
    error: errors.length
      ? `Web 搜索失败（${errors.join('；')}）`
      : '未配置可用的 Web 搜索后端（请设置环境变量 TAVILY_API_KEY / BRAVE_API_KEY 或在设置面板配置；科研文献请优先改用 pubmed_search / europepmc_search / openalex_search）',
  }
}

export type WebSearchTestResult = {
  ok: boolean
  provider: string
  backend?: string
  latencyMs: number
  count: number
  sampleTitle?: string
  error?: string
}

/** 轻量连通性测试：验证当前配置的 Web 搜索后端是否可用 */
export async function testWebSearchConnection(): Promise<WebSearchTestResult> {
  const cfg = resolveWebSearchConfig()
  const t0 = Date.now()
  try {
    const res: any = await webSearch({ query: 'serendip biomedical research', num: 2 })
    const latencyMs = Date.now() - t0
    if (res?.error) {
      return {
        ok: false,
        provider: cfg.provider,
        latencyMs,
        count: 0,
        error: String(res.error),
      }
    }
    const list: any[] = Array.isArray(res?.results) ? res.results : []
    return {
      ok: true,
      provider: cfg.provider,
      backend: String(res?.backend || cfg.provider),
      latencyMs,
      count: list.length,
      sampleTitle: list[0]?.title ? String(list[0].title).slice(0, 80) : undefined,
    }
  } catch (e) {
    return {
      ok: false,
      provider: cfg.provider,
      latencyMs: Date.now() - t0,
      count: 0,
      error: e instanceof Error ? e.message : String(e),
    }
  }
}

/** HTML → 正文抽取（优先取 <article>/<main>，去噪并保留段落结构） */
export function extractReadableHtml(html: string): { title: string; text: string } {
  const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)
  const title = titleM ? decodeEntities(titleM[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()) : ''

  const articleM = html.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)
  const mainM = html.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)
  const stripToText = (src: string) =>
    decodeEntities(
      src
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
        .replace(/<(?:nav|header|footer|aside|form)[\s\S]*?<\/(?:nav|header|footer|aside|form)>/gi, ' ')
        .replace(/<\/(?:p|div|section|article|li|tr|h[1-6])>/gi, '\n')
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
        .replace(/[ \t\r\f\v]+/g, ' ')
        .replace(/\n\s*\n+/g, '\n\n')
        .trim()
    )

  let text = ''
  if (articleM) {
    const candidate = stripToText(articleM[1])
    if (candidate.length >= 400) text = candidate
  }
  if (!text && mainM) {
    const candidate = stripToText(mainM[1])
    if (candidate.length >= 400) text = candidate
  }
  if (!text) text = stripToText(html)
  if (text.length > 12000) text = text.slice(0, 12000) + '…'
  return { title, text }
}

/** 可插拔网页精读：直连 fetch + 正文抽取 → Tavily Extract → z-ai page_reader */
export async function webRead(args: { url: string }) {
  const url = String(args.url || '').trim()
  if (!/^https?:\/\//i.test(url)) return { error: '非法 URL' }
  const cfg = resolveWebSearchConfig()
  const errors: string[] = []

  // 1) 直连 fetch + HTML 正文抽取
  try {
    const res = await fetchWithRetry(url)
    if (res.ok) {
      const ct = (res.headers.get('content-type') || '').toLowerCase()
      const raw = await res.text()
      if (ct.includes('text/plain') || ct.includes('text/markdown') || ct.includes('application/json')) {
        const text = raw.trim().slice(0, 12000)
        if (text.length >= 80) return { title: '', url: res.url || url, text, backend: 'direct_fetch' }
      } else {
        const { title, text } = extractReadableHtml(raw)
        const isBotWall = /just a moment|enable javascript|cloudflare|access denied/i.test(title + ' ' + text.slice(0, 300))
        if (text.length >= 200 && !isBotWall) {
          return { title, url: res.url || url, text, backend: 'direct_fetch' }
        }
        errors.push('direct_fetch: 正文过短或疑似反爬拦截')
      }
    } else {
      errors.push(`direct_fetch: HTTP ${res.status}`)
    }
  } catch (e) {
    errors.push(`direct_fetch: ${e instanceof Error ? e.message : String(e)}`)
  }

  // 2) Tavily Extract
  if (cfg.tavilyApiKey) {
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
    try {
      const resp = await fetch(`${TAVILY_API}/extract`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'User-Agent': UA },
        body: JSON.stringify({ api_key: cfg.tavilyApiKey, urls: [url] }),
        signal: ctrl.signal,
      })
      if (resp.ok) {
        const json: any = await resp.json()
        const first = json?.results?.[0]
        const text = String(first?.raw_content || '').trim().slice(0, 12000)
        if (text.length >= 80) {
          return { title: String(first?.title || ''), url: String(first?.url || url), text, backend: 'tavily_extract' }
        }
      } else {
        errors.push(`tavily_extract: HTTP ${resp.status}`)
      }
    } catch (e) {
      errors.push(`tavily_extract: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      clearTimeout(timer)
    }
  }

  // 3) z-ai SDK page_reader 兜底
  const z = await tryGetZai()
  if (z) {
    try {
      const result = await z.functions.invoke('page_reader', { url })
      const d = result?.data || {}
      const { title, text } = extractReadableHtml(String(d.html || ''))
      if (text) return { title: d.title || title, url: d.url || url, text, backend: 'zai_reader' }
    } catch (e) {
      errors.push(`zai_reader: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  return { error: `网页读取失败（${errors.join('；')}）`, url }
}
