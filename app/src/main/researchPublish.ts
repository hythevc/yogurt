import { createHash, randomUUID } from 'node:crypto'
import type { ResearchContent, ResearchError, ResearchPreview, ResearchProjectChoice, ResearchResult } from '../shared/types'

type Config = { origin: string; key: string }
type Account = { id: string; accessToken: string; expiresAt: number }
type Snapshot = { identity: string; title: string; text: string }
type Project = ResearchProjectChoice & { role: string }
type Source = { id: string; revision: string; version_id: string; title: string; kind: string; text: string; locator: unknown }
type Payload = {
  p_project_id: string; p_source_id: string; p_expected_revision: string; p_mutation_id: string
  p_title: string; p_kind: 'text'; p_text: string; p_locator: { type: 'meeting'; session_id: string }
}
type Draft = {
  preview: ResearchPreview; read: () => ResearchResult<Snapshot>; meeting: Snapshot; account: Account
  payload: Payload; pending: boolean
}
type Flow = { id: string; email?: string; draft?: Draft; busy?: boolean }
type Fetcher = typeof fetch

// Research snapshots include up to 50 sources and 20 reports. JSON escapes may expand
// text sixfold, and a source includes both its raw text and canonical paragraph copies.
const MAX_RESPONSE_BYTES = 32 * 1024 * 1024
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/
const validId = (id: unknown): id is string => typeof id === 'string' && UUID.test(id)
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
const failure = <T = never>(error: ResearchError): ResearchResult<T> => ({ ok: false, error })
const success = <T>(value: T): ResearchResult<T> => ({ ok: true, value })
const writable = (role: string) => role === 'owner' || role === 'editor'

function publishable(key: string) {
  if (/^sb_publishable_[\w-]+$/.test(key)) return true
  const parts = key.split('.')
  if (parts.length !== 3) return false
  try { return JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role === 'anon' } catch { return false }
}

/** Use only the hosted project origin and its public browser key. */
export function researchConfig(url?: string, key?: string): Config | undefined {
  if (!url || !key || key.length > 4096 || !publishable(key)) return undefined
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || !/^[a-z0-9-]+\.supabase\.co$/.test(u.hostname) || u.port || u.username || u.password || u.pathname !== '/' || u.search || u.hash) return undefined
    return { origin: u.origin, key }
  } catch { return undefined }
}

function stableId(namespace: string, parts: readonly string[]): string {
  const bytes = createHash('sha256').update(JSON.stringify([namespace, ...parts])).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 15) | 128
  bytes[8] = (bytes[8] & 63) | 128
  const hex = bytes.toString('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function validResearchSnapshot(snapshot: Snapshot): ResearchResult<Snapshot> {
  const title = snapshot.title.trim()
  const text = snapshot.text.replace(/\r\n?/g, '\n')
  if (!title || !text.trim()) return failure('empty')
  if (title.includes('\0') || text.includes('\0')) return failure('invalid')
  if ([...title].length > 200 || Buffer.byteLength(text) > 32768 || text.split(/\n[ \t]*\n+/).filter(p => /[^ \t\r\n]/.test(p)).length > 1000) return failure('limit')
  return success({ identity: snapshot.identity, title, text })
}

function sameSnapshot(a: Snapshot, b: Snapshot) {
  return a.identity === b.identity && a.title === b.title && a.text === b.text
}

async function boundedJSON(response: Response): Promise<unknown> {
  const input = response.body?.getReader()
  if (!input) return undefined
  if (Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    await input.cancel()
    throw new Error('Research response too large')
  }
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const chunks: string[] = []
  let bytes = 0
  try {
    for (let next = await input.read(); !next.done; next = await input.read()) {
      bytes += next.value.byteLength
      if (bytes > MAX_RESPONSE_BYTES) throw new Error('Research response too large')
      chunks.push(decoder.decode(next.value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return JSON.parse(chunks.join(''))
  } catch (error) {
    await input.cancel().catch(() => undefined)
    throw error
  } finally { input.releaseLock() }
}

function projectOf(raw: unknown): Project | undefined {
  const p = record(raw)
  if (!p || !validId(p.id) || typeof p.name !== 'string' || typeof p.role !== 'string') return undefined
  return { id: p.id, name: p.name, role: p.role }
}

function sourceOf(raw: unknown, projectId: string): Source | undefined {
  const s = record(raw)
  if (!s || s.project_id !== projectId || !validId(s.id) || s.deleted !== false || !validId(s.version_id) ||
    typeof s.revision !== 'string' || !/^[1-9]\d{0,18}$/.test(s.revision) || BigInt(s.revision) > 9223372036854775807n ||
    typeof s.title !== 'string' || s.kind !== 'text' || typeof s.text !== 'string') return undefined
  return { id: s.id, revision: s.revision, version_id: s.version_id, title: s.title, kind: s.kind, text: s.text, locator: s.locator }
}

function sameSource(s: Source | undefined, p: Payload) {
  const locator = record(s?.locator)
  return !!s && s.id === p.p_source_id && s.title === p.p_title && s.kind === p.p_kind && s.text === p.p_text &&
    !!locator && Object.keys(locator).length === 2 && locator.type === p.p_locator.type && locator.session_id === p.p_locator.session_id
}

/** Owns the bearer and a single authenticated sharing flow inside Electron's main process. */
export function createResearchPublisher(config: Config | undefined, fetcher: Fetcher = fetch) {
  let account: Account | undefined
  let expiry: ReturnType<typeof setTimeout> | undefined
  let flow: Flow | undefined
  let writing = false

  function invalidateSession() {
    clearTimeout(expiry)
    expiry = undefined
    account = undefined
    if (flow) { flow.draft = undefined; flow.email = undefined }
  }

  function currentAccount() {
    if (account && account.expiresAt <= Date.now()) invalidateSession()
    return account
  }

  async function request(path: string, body: unknown, session?: Account, options: { code?: boolean; empty?: boolean } = {}): Promise<ResearchResult<unknown>> {
    if (!config) return failure('unavailable')
    try {
      const response = await fetcher(`${config.origin}${path}`, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20_000),
        headers: { apikey: config.key, 'content-type': 'application/json', ...(session ? { authorization: `Bearer ${session.accessToken}` } : {}) },
        body: JSON.stringify(body),
      })
      if (response.status === 401 && session) {
        void response.body?.cancel().catch(() => undefined)
        if (account === session) invalidateSession()
        return failure('signed-out')
      }
      if (response.status === 429 || response.status >= 500 || options.code && !response.ok || response.ok && options.empty) {
        void response.body?.cancel().catch(() => undefined)
        if (response.status === 429) return failure('rate-limited')
        if (response.status >= 500) return failure('network')
        return response.ok ? success(undefined) : failure('code')
      }
      const raw = await boundedJSON(response)
      if (response.ok) return success(raw)
      const message = record(raw)?.message
      if (response.status === 403 || message === 'research_access_denied') return failure('access')
      if (message === 'research_source_unavailable') return failure('gone')
      if (message === 'research_revision_conflict') return failure('conflict')
      if (message === 'research_limit_reached') return failure('limit')
      return failure('invalid')
    } catch { return failure('network') }
  }

  const rpc = (name: 'research_list_projects' | 'research_get_project' | 'research_save_source', body: unknown, session: Account) => request(`/rest/v1/rpc/${name}`, body, session)
  const active = (f: Flow, a?: Account) => flow === f && (a === undefined || currentAccount() === a)

  async function projectState(a: Account, projectId: string, sourceId: string): Promise<ResearchResult<{ project: Project; source?: Source }>> {
    const r = await rpc('research_get_project', { p_project_id: projectId }, a)
    if (!r.ok) return r
    const snapshot = record(r.value)
    const project = projectOf(snapshot?.project)
    if (!project || project.id !== projectId || !Array.isArray(snapshot?.sources) || !Array.isArray(snapshot?.tombstones)) return failure('network')
    if (!writable(project.role)) return failure('access')
    if (snapshot.tombstones.some(t => record(t)?.source_id === sourceId)) return failure('gone')
    const current = snapshot.sources.find(s => record(s)?.id === sourceId)
    const source = sourceOf(current, projectId)
    if (current !== undefined && !source) return failure('network')
    return success({ project, source })
  }

  return {
    status: () => !!config,
    open() {
      if (!config) return failure<{ flowId: string; signedIn: boolean }>('unavailable')
      const signedIn = !!currentAccount()
      flow = { id: randomUUID() }
      return success({ flowId: flow.id, signedIn })
    },
    close(id: unknown) { if (flow && flow.id === id) flow = undefined },
    async requestCode(id: unknown, email: unknown): Promise<ResearchResult<void>> {
      const f = flow
      if (!f || f.id !== id || f.busy || typeof email !== 'string') return failure('invalid')
      const address = email.trim()
      if (address.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) return failure('invalid')
      f.busy = true
      f.email = undefined
      try {
        const r = await request('/auth/v1/otp', { email: address, create_user: false }, undefined, { empty: true })
        if (!active(f)) return failure('changed')
        if (!r.ok) return r
        f.email = address
        return success(undefined)
      } finally { f.busy = false }
    },
    async verifyCode(id: unknown, code: unknown): Promise<ResearchResult<void>> {
      const f = flow
      if (!f || f.id !== id || !f.email || f.busy || typeof code !== 'string' || !/^\d{6,10}$/.test(code.trim())) return failure('code')
      f.busy = true
      try {
        const r = await request('/auth/v1/verify', { email: f.email, token: code.trim(), type: 'email' }, undefined, { code: true })
        if (!active(f)) return failure('changed')
        if (!r.ok) return r
        const auth = record(r.value)
        const user = record(auth?.user)
        if (!auth || !validId(user?.id) || typeof auth.access_token !== 'string' || !auth.access_token || auth.access_token.length > 8192 ||
          typeof auth.expires_in !== 'number' || !Number.isFinite(auth.expires_in) || auth.expires_in <= 0) return failure('network')
        invalidateSession()
        const lifetime = Math.min(auth.expires_in, 86_400) * 1000
        account = { id: user.id, accessToken: auth.access_token, expiresAt: Date.now() + lifetime }
        expiry = setTimeout(invalidateSession, lifetime)
        expiry.unref()
        return success(undefined)
      } finally { f.busy = false }
    },
    async signOut(id: unknown) {
      if (!flow || flow.id !== id) return
      const a = account
      invalidateSession()
      flow = undefined
      if (a) await request('/auth/v1/logout?scope=local', {}, a, { empty: true })
    },
    async projects(id: unknown): Promise<ResearchResult<ResearchProjectChoice[]>> {
      const f = flow
      const a = currentAccount()
      if (!f || f.id !== id || !a) return failure('signed-out')
      const r = await rpc('research_list_projects', {}, a)
      if (!r.ok) return r
      if (!active(f, a)) return failure('changed')
      const projects = record(r.value)?.projects
      if (!Array.isArray(projects)) return failure('network')
      return success(projects.flatMap(raw => {
        const p = projectOf(raw)
        return p && writable(p.role) ? [{ id: p.id, name: p.name }] : []
      }))
    },
    async preview(id: unknown, projectId: unknown, content: ResearchContent, read: Draft['read']): Promise<ResearchResult<ResearchPreview>> {
      const f = flow
      const a = currentAccount()
      if (!f || f.id !== id || !a) return failure('signed-out')
      if (!validId(projectId) || f.busy || writing) return failure('invalid')
      f.draft = undefined
      const local = read()
      if (!local.ok) return local
      const meeting = local.value
      const sourceId = stableId('calltale-desktop/source/v1', [a.id, projectId, meeting.identity, content])
      f.busy = true
      try {
        const remote = await projectState(a, projectId, sourceId)
        if (!remote.ok) return remote
        if (!active(f, a)) return failure('changed')
        const current = read()
        if (!current.ok || !sameSnapshot(meeting, current.value)) return failure('changed')
        const { project, source } = remote.value
        const revision = source?.revision ?? '0'
        const sessionId = stableId('calltale-desktop/meeting/v1', [projectId, a.id, meeting.identity])
        const payload: Payload = {
          p_project_id: projectId, p_source_id: sourceId, p_expected_revision: revision,
          p_mutation_id: stableId('calltale-desktop/mutation/v1', [sourceId, revision, meeting.title, meeting.text]),
          p_title: meeting.title, p_kind: 'text', p_text: meeting.text, p_locator: { type: 'meeting', session_id: sessionId },
        }
        const preview = { id: randomUUID(), title: meeting.title, text: meeting.text, project: { id: project.id, name: project.name }, revising: !!source }
        f.draft = { preview, read, meeting, account: a, payload, pending: false }
        return success(preview)
      } finally { f.busy = false }
    },
    async publish(id: unknown, previewId: unknown): Promise<ResearchResult<void>> {
      const f = flow
      const a = currentAccount()
      if (!f || f.id !== id || !a) return failure('signed-out')
      const draft = f.draft
      if (!draft || draft.account !== a || draft.preview.id !== previewId || f.busy || writing) return failure('changed')
      const { payload } = draft
      f.busy = true
      writing = true
      try {
        const remote = await projectState(a, payload.p_project_id, payload.p_source_id)
        if (!remote.ok) {
          if (remote.error === 'access' || remote.error === 'gone') f.draft = undefined
          if (draft.pending && (remote.error === 'access' || remote.error === 'gone' || remote.error === 'signed-out')) return failure('uncertain')
          return remote
        }
        if (!active(f, a) || f.draft !== draft) return failure('changed')
        const local = draft.read()
        if (!local.ok || !sameSnapshot(draft.meeting, local.value)) { f.draft = undefined; return failure(draft.pending ? 'uncertain' : 'changed') }
        const source = remote.value.source
        if (remote.value.project.name !== draft.preview.project.name) { f.draft = undefined; return failure(draft.pending ? 'uncertain' : 'changed') }
        if (sameSource(source, payload)) { f.draft = undefined; return success(undefined) }
        if ((source?.revision ?? '0') !== payload.p_expected_revision) { f.draft = undefined; return failure(draft.pending ? 'uncertain' : 'conflict') }
        const r = await rpc('research_save_source', payload, a)
        if (!r.ok) {
          if (r.error === 'access' || r.error === 'gone' || r.error === 'conflict') f.draft = undefined
          if (r.error === 'network') draft.pending = true
          if (draft.pending && (r.error === 'access' || r.error === 'gone' || r.error === 'conflict' || r.error === 'signed-out')) return failure('uncertain')
          return r
        }
        const verified = sourceOf(record(r.value)?.source, payload.p_project_id)
        if (!verified || !sameSource(verified, payload) || BigInt(verified.revision) !== BigInt(payload.p_expected_revision) + 1n) {
          draft.pending = true
          return failure(active(f, a) && f.draft === draft ? 'network' : 'uncertain')
        }
        if (f.draft === draft) f.draft = undefined
        return success(undefined)
      } finally { f.busy = false; writing = false }
    },
  }
}

export type ResearchPublisher = ReturnType<typeof createResearchPublisher>
