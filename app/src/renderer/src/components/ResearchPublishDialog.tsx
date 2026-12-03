import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, CircleAlert } from 'lucide-react'
import { t } from '../../../shared/i18n'
import type { NoteStatus, ResearchContent, ResearchError, ResearchPreview, ResearchProjectChoice, ResearchResult } from '../../../shared/types'
import { tx } from '../i18n'
import { Modal, ModalClose } from './Modal'

// Copy for the operator-configured CallTale integration uses the English fallback until it is localized.
const copy = {
  publish: 'Publish to research…',
  title: 'Publish to research',
  signIn: 'Sign in with your CallTale account to see your research projects.',
  signInAgain: 'Sign in again',
  email: 'Email address',
  sendCode: 'Send code',
  verifyCode: 'Verify code',
  sentCode: 'Enter the code sent to {email}.',
  resendCode: 'Send another code',
  signOut: 'Sign out',
  project: 'Shared project',
  projectWithId: '{id} · {project}',
  selectProject: 'Choose a project',
  noProjects: 'You need owner or editor access to a shared research project. Ask a project owner for access, then refresh.',
  refresh: 'Refresh projects',
  content: 'Meeting content',
  selectContent: 'Choose what to publish',
  summaryPending: 'Summary (generating)',
  summaryUnavailable: 'Summary (unavailable)',
  review: 'Review preview',
  reviewTitle: 'Review publication',
  previewText: 'Text to publish',
  disclosure: 'Publishing “{title}” will make this title and text visible to members of the shared project “{project}”.',
  revising: 'Publishing can update the existing source. Project members can still see its previous versions.',
  confirm: 'Publish to project',
  retryPublish: 'Try publishing again',
  previewAgain: 'Preview again',
  sendingCode: 'Sending code…',
  verifying: 'Verifying code…',
  loadingProjects: 'Loading projects…',
  publishing: 'Publishing…',
  signingOut: 'Signing out…',
  published: 'Published to “{project}”.',
  unavailable: 'Publishing is unavailable for this meeting. Open a finished meeting and try again.',
  expired: 'Your CallTale session expired. Sign in again to continue.',
  invalid: 'This content cannot be published. Try another content type.',
  invalidEmail: 'Check the email address for your existing CallTale account and try again.',
  invalidCode: 'Enter the code from your email or request a new one.',
  network: 'Check your connection and try again.',
  networkPublish: 'The send could not be confirmed. Check your connection, then retry from this preview.',
  rateLimited: 'Too many requests. Wait a moment and try again.',
  code: 'That code is incorrect or has expired. Check your email or request a new code.',
  access: 'You need owner or editor access to publish to this project. Refresh projects and choose one you can edit.',
  conflict: 'This source changed in the shared project. Refresh the project and review a new preview before publishing.',
  gone: 'This meeting or its published source is no longer available. Try another meeting or content type.',
  limit: 'The title or text exceeds the project limits. Shorten it in the meeting or choose another content type.',
  changed: 'The meeting changed after this preview. Review a new preview before publishing.',
  notReady: 'Finish recording and let the meeting save before preparing a preview.',
  empty: 'This content is empty or unavailable. Choose another content type.',
  uncertain: 'An earlier send may have succeeded. Check the shared project before preparing a new preview.',
}

export const researchPublishLabel = () => t(copy.publish)

type Stage = 'opening' | 'email' | 'code' | 'choose' | 'done'
type Action = 'open' | 'send-code' | 'verify' | 'projects' | 'preview' | 'publish' | 'sign-out'
type Failure = { action: Action; reason: ResearchError | 'local-save' }

async function attempt<T>(call: () => Promise<ResearchResult<T>>): Promise<ResearchResult<T>> {
  try { return await call() } catch { return { ok: false, error: 'network' } }
}

function errorText({ action, reason }: Failure): string {
  switch (reason) {
    case 'local-save': return t("Couldn't save your latest changes. Return to your note and try again.")
    case 'signed-out': return t(copy.expired)
    case 'invalid': return t(action === 'send-code' ? copy.invalidEmail : action === 'verify' ? copy.invalidCode : copy.invalid)
    case 'network': return t(action === 'publish' ? copy.networkPublish : copy.network)
    case 'rate-limited': return t(copy.rateLimited)
    case 'changed': return t(action === 'publish' ? copy.changed : copy.notReady)
    default: return t(copy[reason])
  }
}

function pendingText(action: Action): string {
  switch (action) {
    case 'open': return t('Loading…')
    case 'send-code': return t(copy.sendingCode)
    case 'verify': return t(copy.verifying)
    case 'projects': return t(copy.loadingProjects)
    case 'preview': return t('Preparing…')
    case 'publish': return t(copy.publishing)
    case 'sign-out': return t(copy.signingOut)
  }
}

function projectLabel(project: ResearchProjectChoice, projects: ResearchProjectChoice[] = []): string {
  const name = project.name.trim().normalize().toLowerCase()
  const duplicates = projects.filter((other) => other.id !== project.id && other.name.trim().normalize().toLowerCase() === name)
  if (!duplicates.length) return project.name
  const suffix = project.id.slice(-8)
  const id = duplicates.some((other) => other.id.endsWith(suffix)) ? project.id : suffix
  return t(copy.projectWithId, { project: project.name, id })
}

export function ResearchPublishDialog({ meetingId, noteStatus, hasSummary, beforeUse, onClose }: {
  meetingId: string; noteStatus: NoteStatus; hasSummary: boolean; beforeUse: () => Promise<boolean>; onClose: () => void
}) {
  const api = window.yogurt.research
  const [stage, setStage] = useState<Stage>('opening')
  const [pending, setPending] = useState<Action | null>('open')
  const [failure, setFailure] = useState<Failure>()
  const [email, setEmail] = useState('')
  const [code, setCode] = useState('')
  const [projects, setProjects] = useState<ResearchProjectChoice[]>()
  const [projectId, setProjectId] = useState('')
  const [content, setContent] = useState<ResearchContent | ''>('')
  const [preview, setPreview] = useState<ResearchPreview>()
  const [published, setPublished] = useState<ResearchProjectChoice>()
  const active = useRef<object | null>(null)
  const selectionVersion = useRef(0)
  const closing = useRef(false)
  const flow = useRef<string | null>(null)
  const focusTarget = useRef<HTMLElement | null>(null)
  const aimFocus = (node: HTMLElement | null) => { focusTarget.current = node }
  const view = preview ? 'preview' : stage === 'choose' && projects?.length ? 'ready' : stage
  useEffect(() => { focusTarget.current?.focus({ preventScroll: true }) }, [view])

  const begin = useCallback((action: Action) => {
    const operation = {}
    active.current = operation
    setPending(action)
    setFailure(undefined)
    return () => active.current === operation
  }, [])
  const finish = useCallback(() => {
    active.current = null
    setPending(null)
  }, [])
  const dropFlow = useCallback(() => {
    active.current = null
    const previous = flow.current
    flow.current = null
    if (previous) void api.close(previous).catch(() => {})
  }, [api])
  const clearSession = useCallback(() => {
    dropFlow()
    setStage('opening')
    setProjects(undefined)
    setProjectId('')
    setContent('')
    setCode('')
    setPreview(undefined)
    setPublished(undefined)
  }, [dropFlow])
  const fail = useCallback((action: Action, reason: Failure['reason']) => {
    if (reason === 'signed-out') clearSession()
    setFailure({ action, reason })
    finish()
  }, [clearSession, finish])
  const loadProjects = useCallback(async (id: string, current = begin('projects')) => {
    setPending('projects')
    setStage('choose')
    setProjects(undefined)
    const result = await attempt(() => api.projects(id))
    if (!current()) return
    if (!result.ok) { fail('projects', result.error); return }
    setProjects(result.value)
    setProjectId((previous) => result.value.some((project) => project.id === previous) ? previous : '')
    finish()
  }, [api, begin, fail, finish])
  const connect = useCallback(async () => {
    if (active.current || closing.current) return
    const current = begin('open')
    const result = await attempt(() => api.open())
    if (!current()) {
      if (result.ok) void api.close(result.value.flowId).catch(() => {})
      return
    }
    if (!result.ok) { fail('open', result.error); return }
    flow.current = result.value.flowId
    if (result.value.signedIn) await loadProjects(result.value.flowId, current)
    else { setStage('email'); finish() }
  }, [api, begin, fail, finish, loadProjects])

  useEffect(() => {
    closing.current = false
    // Let Strict Mode's first mount clean up before opening an IPC flow.
    queueMicrotask(() => { void connect() })
    return () => { closing.current = true; dropFlow() }
  }, [connect, dropFlow])

  const sendCode = async () => {
    const id = flow.current
    if (!id || active.current || !email.trim()) return
    const current = begin('send-code')
    const result = await attempt(() => api.requestCode(id, email.trim()))
    if (!current()) return
    if (!result.ok) { fail('send-code', result.error); return }
    setCode('')
    setStage('code')
    finish()
  }
  const validCode = /^\d{6,10}$/.test(code.trim())
  const verify = async () => {
    const id = flow.current
    if (!id || active.current || !validCode) return
    const current = begin('verify')
    const result = await attempt(() => api.verifyCode(id, code.trim()))
    if (!current()) return
    if (!result.ok) { fail('verify', result.error); return }
    setCode('')
    await loadProjects(id, current)
  }
  const signOut = async () => {
    const id = flow.current
    if (!id || active.current) return
    const current = begin('sign-out')
    const result = await attempt(async () => { await api.signOut(id); return { ok: true, value: undefined } })
    if (!current()) return
    if (!result.ok) { fail('sign-out', result.error); return }
    clearSession()
    setEmail('')
    await connect()
  }

  const changeSelection = () => { selectionVersion.current += 1; setPreview(undefined); setFailure(undefined) }
  const refreshProjects = () => { if (flow.current && !active.current) void loadProjects(flow.current) }
  const summaryPending = noteStatus === 'waiting' || noteStatus === 'writing'
  const summaryAvailable = hasSummary && !summaryPending
  const publishFailed = failure?.action === 'publish' ? failure.reason : undefined
  const lostPreview = publishFailed !== undefined && !['network', 'rate-limited', 'local-save'].includes(publishFailed)
  const reload = publishFailed === 'conflict' || publishFailed === 'access'
  const back = () => { changeSelection(); if (reload) refreshProjects() }

  const useSnapshot = async (action: 'preview' | 'publish') => {
    const id = flow.current
    if (!id || active.current || !projectId || !content || (content === 'summary' && !summaryAvailable)) return
    if (action === 'publish' && (!preview || lostPreview)) return
    const current = begin(action)
    const selection = selectionVersion.current
    const saved = await beforeUse().catch(() => false)
    if (!current()) return
    if (selection !== selectionVersion.current) { finish(); return }
    if (!saved) { fail(action, 'local-save'); return }
    if (action === 'publish' && preview) {
      const result = await attempt(() => api.publish(id, preview.id))
      if (!current()) return
      if (!result.ok) { fail(action, result.error); return }
      setPublished(preview.project)
      setPreview(undefined)
      setStage('done')
    } else {
      const result = await attempt(() => api.preview(id, meetingId, projectId, content))
      if (!current()) return
      if (selection !== selectionVersion.current) { finish(); return }
      if (!result.ok) { fail(action, result.error); return }
      setPreview(result.value)
    }
    finish()
  }

  const closeStart = () => { closing.current = true; dropFlow() }
  const busy = pending !== null
  const statusText = pending ? pendingText(pending) : undefined
  const ready = view === 'ready'
  const choosing = stage === 'choose' && !preview
  return (
    <Modal title={t(preview ? copy.reviewTitle : copy.title)} testId="research-publish-dialog" busy={pending === 'publish'}
      onCloseStart={closeStart} onCancel={onClose} description={stage === 'email' ? t(copy.signIn) : undefined}>
      <div className="research-publish-body">
        {stage === 'email' && <form id="research-sign-in-form" onSubmit={(event) => { event.preventDefault(); void sendCode() }}>
          <label className="research-publish-field">
            {t(copy.email)}
            <input ref={aimFocus} data-dialog-focus data-testid="research-email" className="settings-name-field" dir="ltr"
              type="email" autoComplete="email" required maxLength={254} value={email} readOnly={busy} onChange={(event) => setEmail(event.target.value)} />
          </label>
        </form>}
        {stage === 'code' && <form id="research-code-form" className="research-publish-form" onSubmit={(event) => { event.preventDefault(); void verify() }}>
          <p role="status">{tx(copy.sentCode, { email: <bdi>{email.trim()}</bdi> })}</p>
          <label className="research-publish-field">
            {t('Code')}
            <input ref={aimFocus} data-dialog-focus data-testid="research-code" className="settings-name-field" dir="ltr"
              type="text" inputMode="numeric" autoComplete="one-time-code" maxLength={10} value={code} readOnly={busy} onChange={(event) => setCode(event.target.value)} />
          </label>
          <div className="research-publish-links">
            <button type="button" className="text-action" disabled={busy} onClick={() => { setCode(''); setFailure(undefined); setStage('email') }}>{t('Back')}</button>
            <button type="button" className="text-action" disabled={busy} onClick={() => void sendCode()}>{t(copy.resendCode)}</button>
          </div>
        </form>}
        {choosing && projects?.length === 0 && <p role="status">{t(copy.noProjects)}</p>}
        {choosing && ready && <div className="research-publish-form">
          <label className="research-publish-field">
            {t(copy.project)}
            <span className="settings-select-wrap">
              <select ref={aimFocus} data-dialog-focus data-testid="research-project" className="settings-select" value={projectId}
                disabled={busy && pending !== 'preview'} onChange={(event) => { changeSelection(); setProjectId(event.target.value) }}>
                <option value="" disabled>{t(copy.selectProject)}</option>
                {projects?.map((project) => <option key={project.id} value={project.id}>{projectLabel(project, projects)}</option>)}
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          </label>
          <label className="research-publish-field">
            {t(copy.content)}
            <span className="settings-select-wrap">
              <select data-testid="research-content" className="settings-select" value={content}
                disabled={busy && pending !== 'preview'} onChange={(event) => { changeSelection(); setContent(event.target.value as ResearchContent) }}>
                <option value="" disabled>{t(copy.selectContent)}</option>
                <option value="notes">{t('Personal notes')}</option>
                <option value="summary" disabled={!summaryAvailable}>{summaryAvailable ? t('Summary') : t(summaryPending ? copy.summaryPending : copy.summaryUnavailable)}</option>
                <option value="transcript">{t('Transcript')}</option>
              </select>
              <ChevronDown size={14} aria-hidden="true" />
            </span>
          </label>
        </div>}
        {preview && <section className="research-publish-form">
          <p className="research-publish-disclosure">{tx(copy.disclosure, { title: <bdi>{preview.title}</bdi>, project: <bdi>{projectLabel(preview.project, projects)}</bdi> })}</p>
          {preview.revising && <p>{t(copy.revising)}</p>}
          <div ref={aimFocus} data-dialog-focus className="research-publish-preview" role="region" aria-label={t(copy.previewText)} tabIndex={0}>
            <h3 data-testid="research-preview-title" dir="auto">{preview.title}</h3>
            <pre data-testid="research-preview-text" dir="auto">{preview.text}</pre>
          </div>
          {content === 'summary' && !summaryAvailable && <p role="status">{summaryPending ? t('Still generating your summary') : t(copy.summaryUnavailable)}</p>}
        </section>}
        {stage === 'done' && published && <p role="status" data-testid="research-success">{tx(copy.published, { project: <bdi>{projectLabel(published, projects)}</bdi> })}</p>}
        {statusText && <p role="status" data-testid="research-status">{statusText}</p>}
        {failure && <div className="inline-error research-publish-error" role="alert" data-testid="research-error">
          <CircleAlert size={14} aria-hidden="true" /><span>{errorText(failure)}</span>
        </div>}
        {(stage === 'choose' || stage === 'done') && <div className="research-publish-links">
          <button type="button" data-testid="research-sign-out" className="text-action" disabled={busy} onClick={() => void signOut()}>{t(copy.signOut)}</button>
          {choosing && <button type="button" data-testid="research-refresh-projects" className="text-action" disabled={busy} onClick={refreshProjects}>{t(copy.refresh)}</button>}
        </div>}
      </div>
      <div className="modal-actions">
        {stage === 'opening' && !busy && <button type="button" className="modal-button primary" onClick={() => void connect()}>{t(failure?.reason === 'signed-out' ? copy.signInAgain : 'Try again')}</button>}
        {stage === 'email' && <button type="submit" form="research-sign-in-form" className="modal-button primary" disabled={busy || !email.trim()}>{t(copy.sendCode)}</button>}
        {stage === 'code' && <button type="submit" form="research-code-form" className="modal-button primary" disabled={busy || !validCode}>{t(copy.verifyCode)}</button>}
        {choosing && ready && <button type="button" data-testid="research-preview-button" className="modal-button primary"
          disabled={busy || !projectId || !content || (content === 'summary' && !summaryAvailable)} onClick={() => void useSnapshot('preview')}>{t(copy.review)}</button>}
        {preview && !lostPreview && <button type="button" data-testid="research-publish-button" className="modal-button primary"
          disabled={busy || (content === 'summary' && !summaryAvailable)} onClick={() => void useSnapshot('publish')}>{t(publishFailed === 'network' ? copy.retryPublish : copy.confirm)}</button>}
        {preview && publishFailed !== 'uncertain' && <button type="button" className="workspace-button" disabled={busy} onClick={back}>{lostPreview ? t(copy.previewAgain) : t('Back')}</button>}
        <ModalClose ref={view === 'opening' || view === 'choose' || view === 'done' ? aimFocus : undefined} type="button" data-testid="research-close" data-dialog-cancel className="workspace-button" disabled={pending === 'publish'}>
          {stage === 'done' || publishFailed === 'uncertain' ? t('Close') : t('Cancel')}
        </ModalClose>
      </div>
    </Modal>
  )
}
