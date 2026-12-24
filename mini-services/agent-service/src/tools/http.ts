// tools/http.ts — 通用 HTTP 请求（25s 超时 + 429/5xx 退避重试）与 NCBI E-utilities 串行限速队列
import { sleep } from '../util'

export const UA = 'SerendipLab/1.0 (research-agent)'
export const FETCH_TIMEOUT_MS = 25_000
export const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils'

async function rawFetch(url: string): Promise<Response> {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS)
  try {
    return await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': UA } })
  } finally {
    clearTimeout(timer)
  }
}

export async function fetchWithRetry(url: string): Promise<Response> {
  let res: Response
  try {
    res = await rawFetch(url)
  } catch {
    await sleep(1500)
    res = await rawFetch(url)
    return res
  }
  if (res.status === 429 || res.status >= 500) {
    await sleep(1500)
    res = await rawFetch(url)
  }
  return res
}

export async function getJson(url: string): Promise<any> {
  const res = await fetchWithRetry(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} @ ${url.slice(0, 120)}`)
  return res.json()
}

export async function getText(url: string): Promise<string> {
  const res = await fetchWithRetry(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} @ ${url.slice(0, 120)}`)
  return res.text()
}

// ---------- eutils 全局串行限速队列（相邻间隔 ≥380ms） ----------
const EUTILS_MIN_INTERVAL = 380
let eutilsChain: Promise<unknown> = Promise.resolve()
let lastEutilsAt = 0

export function eutils<T>(fn: () => Promise<T>): Promise<T> {
  const run = async () => {
    const wait = Math.max(0, EUTILS_MIN_INTERVAL - (Date.now() - lastEutilsAt))
    if (wait > 0) await sleep(wait)
    lastEutilsAt = Date.now()
    return fn()
  }
  const p = eutilsChain.then(run, run)
  eutilsChain = p.then(
    () => undefined,
    () => undefined
  )
  return p
}
