import { describe, expect, it, vi } from 'vitest'
import { createResearchPublisher, researchConfig, validResearchSnapshot } from '../src/main/researchPublish'
import type { ResearchResult } from '../src/shared/types'

const projectId = 'c77e3bda-8a23-4f71-93df-8dd1dbb190a6'
const userId = '859e02df-4ace-4593-9df5-6d3ba33d42aa'
const versionId = '3b15bf71-d8fc-495b-8cf8-f7ab96dbb1cf'
const config = researchConfig('https://calltale-test.supabase.co', 'sb_publishable_fixture')!
const snapshot = { identity: 'synthetic-import', title: 'Planning', text: 'Approved synthetic notes.' }

function value<T>(result: ResearchResult<T>) {
  if (!result.ok) throw Error(`Unexpected result: ${result.error}`)
  return result.value
}

function fixture() {
  const project = { id: projectId, name: 'Team planning', role: 'editor' }
  const viewer = { id: versionId, name: 'Read only', role: 'viewer' }
  const tombstones: { source_id: string }[] = []
  let current: Record<string, unknown> | undefined
  const saved: Record<string, unknown>[] = []
  let failSave: 'before' | 'after' | 'malformed' | undefined
  let expired = false
  const f = vi.fn<typeof fetch>(async (url, opts) => {
    expect(typeof url).toBe('string')
    expect(opts?.redirect).toBe('error')
    const path = new URL(String(url)).pathname
    expect(opts?.method).toBe('POST')
    const headers = new Headers(opts?.headers)
    const body = JSON.parse(String(opts?.body))
    expect(headers.get('apikey')).toBe('sb_publishable_fixture')
    if (path === '/auth/v1/otp') {
      expect(body).toEqual({ email: 'member@example.invalid', create_user: false })
      return Response.json({})
    }
    if (path === '/auth/v1/verify') {
      expect(body).toEqual({ email: 'member@example.invalid', token: '123456', type: 'email' })
      return Response.json({ access_token: 'fixture-user-token', refresh_token: 'never-forward', expires_in: 3600, user: { id: userId } })
    }
    expect(headers.get('authorization')).toBe('Bearer fixture-user-token')
    if (expired) return Response.json({}, { status: 401 })
    if (path.endsWith('/research_list_projects')) return Response.json({ projects: [project, viewer] })
    if (path.endsWith('/research_get_project')) return Response.json({ project, sources: current ? [current] : [], tombstones })
    if (path.endsWith('/research_save_source')) {
      saved.push(body)
      if (failSave === 'before') throw Error('connection lost before write')
      current = {
        id: body.p_source_id, project_id: body.p_project_id, version_id: versionId, revision: String(BigInt(body.p_expected_revision) + 1n),
        title: body.p_title, text: body.p_text, kind: body.p_kind, locator: body.p_locator, deleted: false,
      }
      if (failSave === 'after') throw Error('response lost after write')
      if (failSave === 'malformed') return Response.json({ source: { ...current, project_id: viewer.id } })
      return Response.json({ source: current })
    }
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 })
    throw Error('Unexpected request')
  })
  const p = createResearchPublisher(config, f)
  const login = async () => {
    const open = value(p.open())
    expect(open.signedIn).toBe(false)
    expect(await p.requestCode(open.flowId, 'member@example.invalid')).toEqual({ ok: true, value: undefined })
    expect(await p.verifyCode(open.flowId, '123456')).toEqual({ ok: true, value: undefined })
    return open.flowId
  }
  return {
    p, f, login, project, tombstones, saves: () => saved, source: () => current,
    failSave: (mode?: typeof failSave) => { failSave = mode },
    expire: () => { expired = true },
    changeSource: (changes: Record<string, unknown>) => { current = { ...current, ...changes } },
  }
}

const read = () => validResearchSnapshot(snapshot)

describe('shared research publication', () => {
  it('is off without the operator supplied HTTPS origin and a publishable key', () => {
    const f = vi.fn<typeof fetch>()
    const p = createResearchPublisher(undefined, f)
    expect(p.status()).toBe(false)
    expect(p.open()).toEqual({ ok: false, error: 'unavailable' })
    expect(f).not.toHaveBeenCalled()
    expect(researchConfig('http://calltale-test.supabase.co', config.key)).toBeUndefined()
    expect(researchConfig(`${config.origin}/other`, config.key)).toBeUndefined()
    expect(researchConfig(config.origin, 'sb_secret_fixture')).toBeUndefined()
    expect(researchConfig('https://supabase.co.evil.invalid', config.key)).toBeUndefined()
  })

  it('never sends meeting text until confirmation and binds the approved account and project', async () => {
    const { p, f, login, saves } = fixture()
    const id = await login()
    expect(value(await p.projects(id))).toEqual([{ id: projectId, name: 'Team planning' }])
    const preview = value(await p.preview(id, projectId, 'notes', read))
    expect(preview.text).toBe(snapshot.text)
    expect(JSON.stringify(f.mock.calls.map(([, opts]) => opts?.body))).not.toContain(snapshot.text)
    expect(await p.publish(id, 'unapproved')).toEqual({ ok: false, error: 'changed' })
    expect(saves()).toHaveLength(0)
    expect(await p.publish(id, preview.id)).toEqual({ ok: true, value: undefined })
    expect(saves()).toHaveLength(1)
    expect(saves()[0]).toMatchObject({ p_project_id: projectId, p_expected_revision: '0', p_title: snapshot.title, p_text: snapshot.text, p_kind: 'text', p_locator: { type: 'meeting' } })
    expect(JSON.stringify(saves())).not.toContain(snapshot.identity)
    expect(JSON.stringify(preview)).not.toContain('fixture-user-token')
  })

  it('reuses the mutation after a failed send and recognizes a committed retry without writing a new revision', async () => {
    const { p, login, saves, failSave } = fixture()
    const id = await login()
    const draft = value(await p.preview(id, projectId, 'notes', read))
    failSave('before')
    expect(await p.publish(id, draft.id)).toEqual({ ok: false, error: 'network' })
    failSave('after')
    expect(await p.publish(id, draft.id)).toEqual({ ok: false, error: 'network' })
    expect(saves()).toHaveLength(2)
    expect(saves()[0]).toEqual(saves()[1])
    expect(await p.publish(id, draft.id)).toEqual({ ok: true, value: undefined })
    expect(saves()).toHaveLength(2)
  })

  it('updates the same source with a new revision when a new preview is approved', async () => {
    const { p, login, saves } = fixture()
    const id = await login()
    const preview = value(await p.preview(id, projectId, 'notes', read))
    expect(await p.publish(id, preview.id)).toEqual({ ok: true, value: undefined })
    const changed = () => validResearchSnapshot({ ...snapshot, text: 'Updated synthetic notes' })
    const next = value(await p.preview(id, projectId, 'notes', changed))
    expect(next.revising).toBe(true)
    expect(await p.publish(id, next.id)).toEqual({ ok: true, value: undefined })
    expect(saves()[1]).toMatchObject({ p_source_id: saves()[0].p_source_id, p_expected_revision: '1' })
    expect(saves()[1].p_mutation_id).not.toEqual(saves()[0].p_mutation_id)
  })

  it('blocks changed local content, revoked project access, tombstones, and expired sessions before a save', async () => {
    const { p, login, project, source, tombstones, saves, expire } = fixture()
    const id = await login()
    let text = snapshot.text
    const readEditable = () => validResearchSnapshot({ ...snapshot, text })
    const stale = value(await p.preview(id, projectId, 'notes', readEditable))
    text = 'New unsent text'
    expect(await p.publish(id, stale.id)).toEqual({ ok: false, error: 'changed' })
    const revoked = value(await p.preview(id, projectId, 'notes', read))
    project.role = 'viewer'
    expect(await p.publish(id, revoked.id)).toEqual({ ok: false, error: 'access' })
    expect(saves()).toHaveLength(0)
    project.role = 'owner'
    const allowed = value(await p.preview(id, projectId, 'notes', read))
    expect(await p.publish(id, allowed.id)).toEqual({ ok: true, value: undefined })
    tombstones.push({ source_id: String(source()?.id) })
    expect(await p.preview(id, projectId, 'notes', read)).toEqual({ ok: false, error: 'gone' })
    expire()
    expect(await p.projects(id)).toEqual({ ok: false, error: 'signed-out' })
    expect(value(p.open()).signedIn).toBe(false)
  })

  it('does not overwrite a newer revision or replay an uncertain write after another collaborator changed it', async () => {
    const { p, login, failSave, changeSource, saves } = fixture()
    const id = await login()
    const first = value(await p.preview(id, projectId, 'notes', read))
    failSave('after')
    expect(await p.publish(id, first.id)).toEqual({ ok: false, error: 'network' })
    changeSource({ revision: '2', text: 'Collaborator update' })
    expect(await p.publish(id, first.id)).toEqual({ ok: false, error: 'uncertain' })
    const next = value(await p.preview(id, projectId, 'notes', read))
    changeSource({ revision: '3', text: 'Second collaborator update' })
    expect(await p.publish(id, next.id)).toEqual({ ok: false, error: 'conflict' })
    expect(saves()).toHaveLength(1)
  })

  it('handles mismatched success replies as unconfirmed', async () => {
    const { p, login, failSave, saves } = fixture()
    const id = await login()
    failSave('malformed')
    const draft = value(await p.preview(id, projectId, 'summary', read))
    expect(await p.publish(id, draft.id)).toEqual({ ok: false, error: 'network' })
    expect(await p.publish(id, draft.id)).toEqual({ ok: true, value: undefined })
    expect(saves()).toHaveLength(1)
  })

  it('ignores a verification response after closing the sign-in flow', async () => {
    const { p, f } = fixture()
    const id = value(p.open()).flowId
    await p.requestCode(id, 'member@example.invalid')
    let finish!: (response: Response) => void
    f.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
    const pending = p.verifyCode(id, '123456')
    p.close(id)
    finish(Response.json({ access_token: 'expired-flow', expires_in: 3600, user: { id: userId } }))
    expect(await pending).toEqual({ ok: false, error: 'changed' })
    expect(value(p.open()).signedIn).toBe(false)
  })

  it('enforces UTF-8 bytes, code point length and the database paragraph limit', () => {
    expect(validResearchSnapshot({ ...snapshot, title: '🚀'.repeat(200), text: '🚀'.repeat(8192) }).ok).toBe(true)
    expect(validResearchSnapshot({ ...snapshot, text: '🚀'.repeat(8193) })).toEqual({ ok: false, error: 'limit' })
    expect(validResearchSnapshot({ ...snapshot, title: '🚀'.repeat(201) })).toEqual({ ok: false, error: 'limit' })
    expect(validResearchSnapshot({ ...snapshot, text: Array(1001).fill('Paragraph').join('\r\n\r\n') })).toEqual({ ok: false, error: 'limit' })
    expect(validResearchSnapshot({ ...snapshot, text: 'one\0two' })).toEqual({ ok: false, error: 'invalid' })
  })
})
