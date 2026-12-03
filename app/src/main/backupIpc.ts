import { app, dialog, ipcMain, shell, type BrowserWindow } from 'electron'
import { join } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { exportBackup, importBackup } from './backup'
import { importCallTale } from './calltaleImport'
import { isFake } from './paths'
import { t } from '../shared/i18n'
import { PRODUCT_NAME } from '../shared/product'
import type { CallTaleImportResult } from '../shared/types'

const pad = (n: number) => String(n).padStart(2, '0')
const today = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const markdownPicker = { title: 'Import CallTale notes', allFiles: 'All files' }

/**
 * Backup and import in Settings. The native picker supplies files, and Show in Finder shows only the last export.
 */
export function hookBackup(d: { db: DatabaseSync; meetingsDir: string; window: () => BrowserWindow | undefined; recording: () => boolean; changed: () => void; beforeExport: () => string | undefined }) {
  let last: string | undefined
  let importing = false
  const fakePath = () => (isFake() ? process.env.YOGURT_BACKUP_PATH : undefined)
  const notifyImport = (added: number) => {
    if (!added) return
    try { d.changed() } catch (e) { console.warn('window refresh after import failed', e) }
  }
  ipcMain.handle('backup:status', () => ({ recording: d.recording() }))
  ipcMain.handle('backup:export', async () => {
    try {
      let unsaved = d.beforeExport()
      if (unsaved) return { ok: false, error: 'unsaved', meetingId: unsaved }
      let path = fakePath()
      if (!path) {
        const opts = { title: t('Export backup'), defaultPath: join(app.getPath('documents'), `${PRODUCT_NAME} backup ${today()}.zip`), filters: [{ name: 'Zip', extensions: ['zip'] }] }
        const win = d.window()
        const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
        if (r.canceled || !r.filePath) return { ok: false, error: 'cancelled' }
        path = r.filePath
      }
      // A save panel is asynchronous; recheck before taking the database snapshot.
      if (d.recording()) return { ok: false, error: 'recording' }
      unsaved = d.beforeExport()
      if (unsaved) return { ok: false, error: 'unsaved', meetingId: unsaved }
      const r = await exportBackup({ db: d.db, meetingsDir: d.meetingsDir, out: path, appVersion: app.getVersion() })
      last = path
      return { ok: true, meetings: r.meetings }
    } catch (e) {
      console.error('backup export failed', e)
      return { ok: false, error: 'failed' }
    }
  })
  ipcMain.handle('backup:import', async () => {
    if (importing) return { ok: false, error: 'failed' }
    importing = true
    try {
      // a recording writes into the database all the time: one thing at a time
      if (d.recording()) return { ok: false, error: 'recording' }
      let path = fakePath()
      if (!path) {
        const opts = { title: t('Import notes'), defaultPath: app.getPath('documents'), properties: ['openFile' as const], filters: [{ name: 'Zip', extensions: ['zip'] }] }
        const win = d.window()
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        if (r.canceled || !r.filePaths[0]) return { ok: false, error: 'cancelled' }
        path = r.filePaths[0]
      }
      if (d.recording()) return { ok: false, error: 'recording' }
      const r = await importBackup({ db: d.db, meetingsDir: d.meetingsDir, zip: path })
      if (r.ok) notifyImport(r.added)
      return r
    } catch (e) {
      console.error('backup import failed', e)
      return { ok: false, error: 'failed' }
    } finally { importing = false }
  })
  ipcMain.handle('backup:import-calltale', async (): Promise<CallTaleImportResult> => {
    if (importing) return { ok: false, error: 'busy' }
    importing = true
    try {
      if (d.recording()) return { ok: false, error: 'recording' }
      const path = isFake() ? process.env.YOGURT_CALLTALE_IMPORT_PATH : undefined
      let paths = path ? [path] : []
      if (!path) {
        const opts = {
          title: t(markdownPicker.title), defaultPath: app.getPath('documents'),
          properties: ['openFile' as const, 'multiSelections' as const],
          filters: [{ name: 'Markdown', extensions: ['md'] }, { name: t(markdownPicker.allFiles), extensions: ['*'] }],
        }
        const win = d.window()
        const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
        if (r.canceled || !r.filePaths.length) return { ok: false, error: 'cancelled' }
        paths = r.filePaths
      }
      if (d.recording()) return { ok: false, error: 'recording' }
      const r = await importCallTale({ db: d.db, paths, recording: d.recording })
      if (r.ok) notifyImport(r.added)
      return r
    } catch {
      console.error('CallTale import failed')
      return { ok: false, error: 'failed' }
    } finally { importing = false }
  })
  ipcMain.on('backup:show', () => { if (last && !isFake()) shell.showItemInFolder(last) })
}
