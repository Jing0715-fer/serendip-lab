// db/artifacts-cache.ts — 超长工具输出落盘、防幻觉已核验来源注册表与会话级工具缓存
import { now, uuid } from '../util'
import { db } from './connection'

// ---------- tool_artifacts（P0：超长工具输出落盘，支持按需分段读取） ----------
export type ToolArtifact = {
  id: string
  sessionId: string
  tool: string
  summary: string
  content: string
  createdAt: number
}

export function saveToolArtifact(sessionId: string, tool: string, content: string, summary: string): ToolArtifact {
  const id = `art_${uuid().slice(0, 12)}`
  const createdAt = now()
  db.run(
    `INSERT INTO tool_artifacts(id,session_id,tool,summary,content,created_at) VALUES(?,?,?,?,?,?)`,
    [id, sessionId, tool, summary.slice(0, 300), content, createdAt]
  )
  return { id, sessionId, tool, summary: summary.slice(0, 300), content, createdAt }
}

export function getToolArtifact(sessionId: string, id: string): ToolArtifact | null {
  const row = db
    .query('SELECT id, session_id, tool, summary, content, created_at FROM tool_artifacts WHERE id=? AND session_id=?')
    .get(id, sessionId) as { id: string; session_id: string; tool: string; summary: string; content: string; created_at: number } | undefined
  if (!row) return null
  return {
    id: row.id,
    sessionId: row.session_id,
    tool: row.tool,
    summary: row.summary,
    content: row.content,
    createdAt: row.created_at,
  }
}

// ---------- verified_sources（P1：防幻觉引用注册表） ----------
export type VerifiedSource = {
  sessionId: string
  refKey: string
  kind: string
  title: string
  url: string
  tool: string
  createdAt: number
}

export function upsertVerifiedSource(
  sessionId: string,
  src: { refKey: string; kind: string; title?: string; url?: string; tool?: string }
) {
  const key = src.refKey.trim()
  if (!key) return
  db.run(
    `INSERT INTO verified_sources(session_id,ref_key,kind,title,url,tool,created_at)
     VALUES(?,?,?,?,?,?,?)
     ON CONFLICT(session_id, ref_key) DO UPDATE SET
       title = CASE WHEN excluded.title != '' THEN excluded.title ELSE verified_sources.title END,
       url = CASE WHEN excluded.url != '' THEN excluded.url ELSE verified_sources.url END`,
    [sessionId, key, src.kind, (src.title || '').slice(0, 300), (src.url || '').slice(0, 500), src.tool || '', now()]
  )
}

export function findVerifiedSource(sessionId: string, refKey: string): VerifiedSource | null {
  const row = db
    .query('SELECT session_id, ref_key, kind, title, url, tool, created_at FROM verified_sources WHERE session_id=? AND ref_key=?')
    .get(sessionId, refKey.trim()) as
    | { session_id: string; ref_key: string; kind: string; title: string; url: string; tool: string; created_at: number }
    | undefined
  if (!row) return null
  return {
    sessionId: row.session_id,
    refKey: row.ref_key,
    kind: row.kind,
    title: row.title,
    url: row.url,
    tool: row.tool,
    createdAt: row.created_at,
  }
}

export function countVerifiedSources(sessionId: string): number {
  const row = db.query('SELECT COUNT(*) as c FROM verified_sources WHERE session_id=?').get(sessionId) as { c: number } | undefined
  return row?.c ?? 0
}

// ---------- tool_cache（P1：会话级工具缓存） ----------
export function getToolCache(sessionId: string, cacheKey: string): unknown | undefined {
  const row = db
    .query('SELECT response FROM tool_cache WHERE session_id=? AND cache_key=?')
    .get(sessionId, cacheKey) as { response: string } | undefined
  if (!row) return undefined
  try {
    return JSON.parse(row.response)
  } catch {
    return row.response
  }
}

export function saveToolCache(sessionId: string, cacheKey: string, tool: string, response: unknown) {
  let serialized: string
  try {
    serialized = JSON.stringify(response)
  } catch {
    return
  }
  db.run(
    `INSERT INTO tool_cache(session_id,cache_key,tool,response,created_at)
     VALUES(?,?,?,?,?)
     ON CONFLICT(session_id, cache_key) DO UPDATE SET response=excluded.response, created_at=excluded.created_at`,
    [sessionId, cacheKey, tool, serialized, now()]
  )
}
