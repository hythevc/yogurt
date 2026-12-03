import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { importCallTale } from '../src/main/calltaleImport'
import { Store } from '../src/main/store'
import { mergeBackup } from '../src/main/backup'

// Output shape from CallTale 0c13c6b's MarkdownMeetingWriter, with synthetic records and notes.
const fixture = join(import.meta.dirname, 'fixtures', 'calltale-meeting.md')
const sessionId = 'session_2026-03-20_14-00-06'
const result = { ok: true, added: 1, skipped: 0, invalid: 0, unsupported: 0, audio: 0 }

describe('CallTale meeting import', () => {
  let dir: string
  let store: Store
  const load = (paths = [fixture], recording = () => false) => importCallTale({ db: store.db, paths, recording })
  const file = async (name: string, text: string | Buffer) => {
    const path = join(dir, name)
    await writeFile(path, text)
    return path
  }
  const saved = () => store.meetings({ limit: 10 })
  beforeEach(async () => { dir = await mkdtemp(join(tmpdir(), 'yogurt-calltale-')); store = new Store(':memory:') })
  afterEach(async () => { store.close(); await rm(dir, { recursive: true, force: true }) })

  it('imports searchable metadata, notes and transcript, preserving equal offsets and multiline text', async () => {
    const source = await readFile(fixture, 'utf8')
    const path = await file('Meeting copy.md', source)
    expect(await load([path])).toEqual(result)
    expect(await readFile(path, 'utf8')).toBe(source)
    const [meeting] = saved()
    const startedAt = Date.parse('2026-03-20T13:00:06Z')
    expect(meeting).toMatchObject({
      source: 'calltale', sourceId: sessionId, title: 'Renewal: "Acme"', titleSource: 'imported',
      startedAt, endedAt: startedAt + 126_000, durationMs: 126_000, state: 'done', app: 'zoom', language: 'en',
      attendees: [{ name: 'Jane Tester', email: null }, { name: 'Ava Patel', email: null }],
    })
    expect(store.notes(meeting.id).enhanced).toBe(source.split('## Notes\n\n')[1].split('\n\n## Transcript\n\n[00:00:00] **You:**')[0])
    expect(store.segments(meeting.id).map(({ track, speaker, startMs, endMs, text }) => ({ track, speaker, startMs, endMs, text }))).toEqual([
      { track: 'me', speaker: 'me', startMs: 0, endMs: 0, text: "Let's review the renewal options." },
      { track: 'them', speaker: null, startMs: 5000, endMs: 5000, text: 'Renewal option one starts in April.\nThe finance team confirmed the dates.' },
      { track: 'them', speaker: 'Ava Patel', startMs: 5000, endMs: 5000, text: 'Renewal option two needs review.' },
      { track: 'them', speaker: null, startMs: 126_000, endMs: 126_000, text: "We'll put the change in writing." },
    ])
    for (const q of ['procurement', 'finance', 'Ava Patel']) {
      expect(store.search(q, 10).map(hit => hit.meetingId)).toEqual([meeting.id])
    }
    expect(store.unenhancedMeetings()).toEqual([])
    expect(store.untranscribedMeetings()).toEqual([])
  })

  it('deduplicates within one selection, across renamed and edited copies, and in Trash', async () => {
    const source = await readFile(fixture, 'utf8')
    const path = await file('Renamed.md', source.replace('procurement', 'finance'))
    expect(await load([fixture, path])).toEqual({ ...result, skipped: 1 })
    const [original] = saved()
    store.setNotes(original.id, { enhanced: 'Edited locally' })
    expect(await load([path])).toEqual({ ...result, added: 0, skipped: 1 })
    expect(store.notes(original.id).enhanced).toBe('Edited locally')
    store.trashMeeting(original.id)
    expect(await load([fixture])).toEqual({ ...result, added: 0, skipped: 1 })
    expect(saved()).toEqual([])
  })

  it('keeps provenance when the same CallTale session travels through a Yogurt backup', async () => {
    const elsewhere = new Store(':memory:')
    try {
      await importCallTale({ db: elsewhere.db, paths: [fixture], recording: () => false })
      expect(mergeBackup(store.db, elsewhere.db).added).toHaveLength(1)
      expect(await load()).toEqual({ ...result, added: 0, skipped: 1 })
    } finally { elsewhere.close() }
  })

  it('reports invalid, unrelated, unsupported and audio selections separately', async () => {
    const source = await readFile(fixture, 'utf8')
    const paths = await Promise.all([
      file('Missing session.md', source.replace(/^x_openoats_session:.*\n/m, '')),
      file('Invalid UTF-8.md', Buffer.from([0xc3, 0x28])),
      file('Unsupported version.md', source.replace('openoats/v1', 'openoats/v2')),
      file('Generic note.md', '# Grocery list\n\nPeaches'),
      file('Recording.M4A', 'audio contents'),
      file('session.json', '{}'),
    ])
    expect(await load([fixture, ...paths, join(dir, 'missing.md')])).toEqual({ ...result, invalid: 3, unsupported: 3, audio: 1 })
    expect(saved()).toHaveLength(1)
  })

  it('leaves unambiguous text intact and refuses a second exact section boundary', async () => {
    const source = await readFile(fixture, 'utf8')
    const ambiguous = await file('Ambiguous.md', source.replace('```markdown\n## Transcript', '```markdown\n\n## Transcript'))
    expect(await load([ambiguous])).toEqual({ ...result, added: 0, invalid: 1 })
    const unclosed = await file('Unclosed fence.md', source.replace('\n```\n\n## Transcript', '\n\n## Transcript')
      .replace('confirmed the dates.', 'confirmed the dates.\u2028Unicode separator.\n[00:00:12] **Them:** Quoted line.'))
    expect(await load([unclosed])).toEqual(result)
    expect(store.notes(saved()[0].id).enhanced).toContain('Example inside the notes.')
    const segments = store.segments(saved()[0].id)
    expect(segments).toHaveLength(4)
    expect(segments[1].text).toContain('dates.\u2028Unicode separator.\n[00:00:12] **Them:** Quoted line.')
  })

  it('leaves the batch untouched when too many utterances are selected', async () => {
    const source = await readFile(fixture, 'utf8')
    const many = await file('Dense.md', source.replace(sessionId, 'session_2026-03-22_14-00-06')
      + '[00:02:06] **Them:** Synthetic utterance.\n\n'.repeat(100_000))
    expect(await load([fixture, many])).toEqual({ ok: false, error: 'limit' })
    expect(saved()).toEqual([])
  })

  it('rolls back valid earlier meetings and their search rows when a database write fails', async () => {
    const source = await readFile(fixture, 'utf8')
    const path = await file('Second.md', source.replace(sessionId, 'session_2026-03-21_14-00-06'))
    store.db.exec(`CREATE TRIGGER reject_second BEFORE INSERT ON meetings
      WHEN NEW.source_id = 'session_2026-03-21_14-00-06' BEGIN
        SELECT RAISE(ABORT, 'fixture insert failed');
      END`)
    await expect(load([fixture, path])).rejects.toThrow('fixture insert failed')
    expect(saved()).toEqual([])
    expect(store.search('procurement', 10)).toEqual([])
    expect(await load()).toEqual(result)
  })

  it('rechecks recording after asynchronous reads and before writing', async () => {
    let recording = false
    const guard = vi.fn(() => recording)
    const pending = load([fixture], guard)
    recording = true
    expect(await pending).toEqual({ ok: false, error: 'recording' })
    expect(guard).toHaveBeenCalledOnce()
    expect(saved()).toEqual([])
  })
})
