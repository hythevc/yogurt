import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hookResearchPublish } from '../src/main/researchPublishIpc'
import type { ResearchPublisher } from '../src/main/researchPublish'
import { openStore, type Store } from '../src/main/store'

const handlers = new Map<string, (...args: unknown[]) => unknown>()
vi.mock('electron', () => ({ ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler) } }))

const frame = {}
const webContents = { mainFrame: frame }
const trusted = { sender: webContents, senderFrame: frame }
const preview = vi.fn<ResearchPublisher['preview']>()
const publish = vi.fn<ResearchPublisher['publish']>()
const mocked = { preview, publish, status: () => true } as unknown as ResearchPublisher
let store: Store
let id: string
let ready: boolean
const call = (name: string, ...args: unknown[]) => handlers.get(`research:${name}`)!(trusted, ...args)

beforeEach(() => {
  handlers.clear()
  preview.mockReset().mockImplementation(async (_flow, _project, _content, read) => read() as never)
  publish.mockReset()
  ready = true
  store = openStore(':memory:')
  id = store.createMeeting({ title: 'Synthetic meeting', startedAt: 10, endedAt: 20, eventId: null, app: null, attendees: [], state: 'done' }).id
  store.setNotes(id, { mine: 'Personal notes', enhanced: null })
  store.addSegments([
    { meetingId: id, track: 'them', startMs: 2000, endMs: 3000, text: 'Approved utterance', speaker: 'Test speaker' },
    { meetingId: id, track: 'me', startMs: 4000, endMs: 5000, text: 'Hidden echo', speaker: 'me', hidden: true },
  ])
  hookResearchPublish({ window: () => ({ webContents, isDestroyed: () => false }) as never, store, ready: () => ready, publisher: mocked })
})

afterEach(() => store.close())

describe('shared research renderer boundary', () => {
  it('only accepts renderer requests from the authorized main frame and valid meeting and content arguments', () => {
    expect(call('status')).toBe(true)
    expect(handlers.get('research:status')!({ sender: {}, senderFrame: frame })).toBe(false)
    expect(handlers.get('research:publish')!({ sender: webContents, senderFrame: {} }, 'flow', 'preview')).toEqual({ ok: false, error: 'unavailable' })
    expect(call('preview', 'flow', '../../private', 'project', 'notes')).toEqual({ ok: false, error: 'unavailable' })
    expect(call('preview', 'flow', id, 'project', 'audio')).toEqual({ ok: false, error: 'unavailable' })
    expect(publish).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
  })

  it('reads the selected content from SQLite, with no notes fallback or hidden transcript exposure', async () => {
    expect(await call('preview', 'flow', id, 'project', 'notes')).toMatchObject({ ok: true, value: { text: 'Personal notes' } })
    expect(await call('preview', 'flow', id, 'project', 'summary')).toEqual({ ok: false, error: 'empty' })
    const r = await call('preview', 'flow', id, 'project', 'transcript')
    expect(r).toMatchObject({ ok: true, value: { text: expect.stringContaining('Approved utterance') } })
    expect(JSON.stringify(r)).not.toContain('Hidden echo')
  })

  it('does not prepare a source from Trash, pending edits or a recording', async () => {
    ready = false
    expect(await call('preview', 'flow', id, 'project', 'notes')).toEqual({ ok: false, error: 'changed' })
    ready = true
    store.db.prepare('UPDATE meetings SET state = ? WHERE id = ?').run('recording', id)
    expect(await call('preview', 'flow', id, 'project', 'notes')).toEqual({ ok: false, error: 'changed' })
    store.db.prepare('UPDATE meetings SET trashed_at = ? WHERE id = ?').run(100, id)
    expect(await call('preview', 'flow', id, 'project', 'notes')).toEqual({ ok: false, error: 'gone' })
  })
})
