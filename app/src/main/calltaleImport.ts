import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { CallTaleImportReport } from '../shared/types'
import type { Person, Segment } from './store'

const SOURCE = 'calltale'
const SCHEMA = 'openoats/v1'
const MAX_FILE_BYTES = 16 * 1024 * 1024
const MAX_BATCH_BYTES = 64 * 1024 * 1024
const MAX_BATCH_SEGMENTS = 100_000
const AUDIO = new Set(['.m4a', '.wav', '.mp3', '.aac', '.ogg', '.opus', '.flac', '.aiff', '.aif', '.caf', '.webm'])
const UTTERANCE = /^\[(\d{2,}):(\d{2}):(\d{2})\] \*\*([^\n]+?):\*\* ([^\n]*)$/
const utf8 = new TextDecoder('utf-8', { fatal: true })

type ImportedSegment = Pick<Segment, 'track' | 'startMs' | 'text' | 'speaker'>
type ImportedMeeting = {
  sourceId: string; title: string; startedAt: number; durationMs: number
  app: string | null; language: string | null; attendees: Person[]
  notes: string; segments: ImportedSegment[]
}

/** CallTale's writer emits plain scalars and double-quoted strings with JSON-compatible escapes. */
function scalar(raw: string | undefined): string | null {
  if (!raw) return null
  if (!raw.startsWith('"')) return raw
  try { return JSON.parse(raw) as string } catch { return null }
}

/** Use the writer's exact blank-line separator. Both free-text sections may contain Markdown. */
function transcriptHeading(lines: string[]): number {
  let section = -1
  let last = lines.length - 1
  while (lines[last] === '') last--
  for (const [i, line] of lines.entries()) {
    if (line !== '## Transcript' || lines[i - 1] !== '' || lines[i + 1] !== '') continue
    const first = lines[i + 2] ?? ''
    if (!UTTERANCE.test(first) && i !== last) continue
    if (section !== -1) return -1
    section = i
  }
  return section
}

/**
 * Read the Markdown emitted by CallTale's MarkdownMeetingWriter. That writer always includes its session ID,
 * even though the broader OpenOats file specification makes the field optional.
 */
function parseMeeting(markdown: string, remainingSegments: number): ImportedMeeting | 'invalid' | 'unsupported' | 'limit' {
  const lines = markdown.replace(/\r\n?/g, '\n').split('\n')
  if (lines[0] !== '---') return 'unsupported'
  const end = lines.indexOf('---', 1)
  if (end < 0) return 'invalid'
  const fields = new Map<string, string>()
  for (const line of lines.slice(1, end)) {
    const pair = /^([a-z_][\w]*):[ \t]*(.*)$/.exec(line)
    if (pair) fields.set(pair[1], pair[2].trimEnd())
  }
  if (scalar(fields.get('schema')) !== SCHEMA) return 'unsupported'

  const sourceId = scalar(fields.get('x_openoats_session'))
  const title = scalar(fields.get('title'))
  const date = scalar(fields.get('date'))
  const duration = fields.get('duration')
  if (!sourceId?.trim() || !title?.trim() || !date || !duration || !/^\d+$/.test(duration)) return 'invalid'
  const startedAt = Date.parse(date), roundedDuration = Number(duration) * 60_000
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(date)
    || !Number.isFinite(startedAt) || !Number.isSafeInteger(roundedDuration) || roundedDuration <= 0) return 'invalid'

  const body = lines.slice(end + 1).join('\n').trimStart()
  const heading = `# ${title}\n`
  const bodyLines = (body.startsWith(heading) ? body.slice(heading.length) : body.replace(/^# [^\n]*\n/, '')).split('\n')
  const transcript = transcriptHeading(bodyLines)
  if (transcript < 0) return 'invalid'
  const notes = bodyLines.slice(0, transcript).join('\n').trim().replace(/^## Notes[ \t]*(?:\n|$)/, '').trim()
  const segments: ImportedSegment[] = []
  const names = new Set<string>()
  const recorder = scalar(fields.get('recorder'))?.trim()
  let durationMs = roundedDuration
  for (let i = transcript + 2; i < bodyLines.length; i++) {
    const line = bodyLines[i]
    const match = bodyLines[i - 1] === '' ? UTTERANCE.exec(line) : null
    if (!match) {
      const previous = segments.at(-1)
      if (previous) previous.text += '\n' + line
      continue
    }
    const [, hours, minutes, seconds, label, text] = match
    const startMs = (Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
    if (!Number.isSafeInteger(startMs) || Number(minutes) >= 60 || Number(seconds) >= 60 || !label.trim()) return 'invalid'
    const track = label === 'You' ? 'me' : 'them'
    const speaker = track === 'me' ? 'me' : label === 'Them' ? null : label
    const name = label === 'You' ? recorder : label === 'Them' ? null : label
    if (name) names.add(name)
    if (segments.length >= remainingSegments) return 'limit'
    segments.push({ track, speaker, startMs, text })
    durationMs = Math.max(durationMs, startMs)
  }
  if ((!notes && !segments.length) || !Number.isSafeInteger(startedAt + durationMs)) return 'invalid'
  for (const segment of segments) segment.text = segment.text.trimEnd()
  return {
    sourceId, title, startedAt, durationMs, notes, segments,
    app: scalar(fields.get('app')), language: scalar(fields.get('language')),
    attendees: Array.from(names, (name) => ({ name, email: null })),
  }
}

/** Read a bounded regular file from the picker without following any Markdown references. */
async function readMarkdown(path: string, remainingBytes: number): Promise<{ text: string; bytes: number } | 'limit' | null> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    const size = stat.size
    if (!stat.isFile() || size > MAX_FILE_BYTES) return null
    if (size > remainingBytes) return 'limit'
    const buffer = Buffer.alloc(size + 1)
    let position = 0
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position, position)
      if (!bytesRead) break
      position += bytesRead
    }
    return position === size ? { text: utf8.decode(buffer.subarray(0, size)), bytes: size } : null
  } finally { await file.close() }
}

export async function importCallTale(o: {
  db: DatabaseSync; paths: string[]; recording: () => boolean
}): Promise<({ ok: true } & CallTaleImportReport) | { ok: false; error: 'recording' | 'limit' }> {
  const report: CallTaleImportReport = { added: 0, skipped: 0, invalid: 0, unsupported: 0, audio: 0 }
  const meetings: ImportedMeeting[] = []
  let remainingBytes = MAX_BATCH_BYTES
  let remainingSegments = MAX_BATCH_SEGMENTS
  for (const path of o.paths) {
    const ext = extname(path).toLowerCase()
    if (ext !== '.md') {
      report[AUDIO.has(ext) ? 'audio' : 'unsupported']++
      continue
    }
    let meeting: ReturnType<typeof parseMeeting> = 'invalid'
    try {
      const markdown = await readMarkdown(path, remainingBytes)
      if (markdown === 'limit') return { ok: false, error: 'limit' }
      if (markdown !== null) {
        remainingBytes -= markdown.bytes
        meeting = parseMeeting(markdown.text, remainingSegments)
      }
    } catch { /* Missing, unreadable and incorrectly encoded source files count as invalid. */ }
    if (meeting === 'limit') return { ok: false, error: 'limit' }
    if (typeof meeting === 'string') report[meeting]++
    else {
      remainingSegments -= meeting.segments.length
      meetings.push(meeting)
    }
  }
  if (o.recording()) return { ok: false, error: 'recording' }
  if (!meetings.length) return { ok: true, ...report }

  const db = o.db
  db.exec('BEGIN IMMEDIATE')
  try {
    // Include Trash in duplicate detection. Take the write lock before checking provenance.
    const has = db.prepare('SELECT 1 FROM meetings WHERE source = ? AND source_id = ?')
    const addMeeting = db.prepare(`INSERT INTO meetings (id, title, started_at, ended_at, duration_ms, app, language, attendees, state, title_source, source, source_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'done', 'imported', ?, ?)`)
    const addNote = db.prepare('INSERT INTO notes (meeting_id, enhanced) VALUES (?, ?)')
    const addSegment = db.prepare('INSERT INTO segments (meeting_id, track, start_ms, end_ms, text, speaker) VALUES (?, ?, ?, ?, ?, ?)')
    for (const meeting of meetings) {
      if (has.get(SOURCE, meeting.sourceId)) { report.skipped++; continue }
      const id = randomUUID()
      addMeeting.run(id, meeting.title, meeting.startedAt, meeting.startedAt + meeting.durationMs, meeting.durationMs, meeting.app,
        meeting.language, JSON.stringify(meeting.attendees), SOURCE, meeting.sourceId)
      if (meeting.notes) addNote.run(id, meeting.notes)
      // The export only gives utterance starts. Indexed text and notes use the normal Store triggers.
      for (const s of meeting.segments) addSegment.run(id, s.track, s.startMs, s.startMs, s.text, s.speaker)
      report.added++
    }
    db.exec('COMMIT')
  } catch (e) { db.exec('ROLLBACK'); throw e }
  return { ok: true, ...report }
}
