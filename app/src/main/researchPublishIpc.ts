import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { ResearchContent, ResearchResult } from '../shared/types'
import type { Store } from './store'
import { transcriptClipboard } from '../shared/exportNotes'
import { isId } from './ipcArgs'
import { validResearchSnapshot, type ResearchPublisher } from './researchPublish'

type Snapshot = { identity: string; title: string; text: string }
const unavailable = { ok: false, error: 'unavailable' } as const

function allowedContent(value: unknown): value is ResearchContent {
  return value === 'notes' || value === 'summary' || value === 'transcript'
}

export function hookResearchPublish(d: {
  window(): BrowserWindow | undefined
  store: Pick<Store, 'meeting' | 'notes' | 'segments'>
  ready(id: string): boolean
  publisher: ResearchPublisher
}) {
  const trusted = (event: IpcMainInvokeEvent) => {
    const window = d.window()
    return !!window && !window.isDestroyed() && event.sender === window.webContents && !!event.senderFrame && event.senderFrame === window.webContents.mainFrame
  }
  const p = d.publisher
  const read = (id: string, content: ResearchContent): ResearchResult<Snapshot> => {
    const meeting = d.store.meeting(id)
    if (!meeting || meeting.trashedAt != null) return { ok: false, error: 'gone' }
    if ((meeting.state !== 'done' && meeting.state !== 'stopped') || meeting.transcriptionPending || !d.ready(id)) return { ok: false, error: 'changed' }
    const notes = d.store.notes(id)
    const text = content === 'transcript' ? transcriptClipboard(d.store.segments(id)).text : content === 'summary' ? notes.enhanced ?? '' : notes.mine
    const identity = JSON.stringify(meeting.source && meeting.sourceId ? [meeting.source, meeting.sourceId] : ['desktop', meeting.id])
    return validResearchSnapshot({ identity, title: meeting.title, text })
  }

  ipcMain.handle('research:status', event => trusted(event) && p.status())
  ipcMain.handle('research:open', event => trusted(event) ? p.open() : unavailable)
  ipcMain.handle('research:close', (event, flow: unknown) => { if (trusted(event)) p.close(flow) })
  ipcMain.handle('research:request-code', (event, flow: unknown, email: unknown) => trusted(event) ? p.requestCode(flow, email) : unavailable)
  ipcMain.handle('research:verify-code', (event, flow: unknown, code: unknown) => trusted(event) ? p.verifyCode(flow, code) : unavailable)
  ipcMain.handle('research:sign-out', (event, flow: unknown) => trusted(event) ? p.signOut(flow) : undefined)
  ipcMain.handle('research:projects', (event, flow: unknown) => trusted(event) ? p.projects(flow) : unavailable)
  ipcMain.handle('research:preview', (event, flow: unknown, id: unknown, project: unknown, content: unknown) => {
    if (!trusted(event) || !isId(id) || !allowedContent(content)) return unavailable
    return p.preview(flow, project, content, () => read(id, content))
  })
  ipcMain.handle('research:publish', (event, flow: unknown, preview: unknown) => trusted(event) ? p.publish(flow, preview) : unavailable)
}
