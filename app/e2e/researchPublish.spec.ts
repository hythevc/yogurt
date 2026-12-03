import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ResearchContent, ResearchError, ResearchProjectChoice } from '../src/shared/types'

const project = { id: 'credit', name: 'Credit workbench' }
const title = 'Budget review'
const text = 'Budget review\n\nThe Q3 budget stays as planned. <em>Literal text</em>'
const email = 'analyst@example.test'
const code = '12345678'

type Scenario = {
  signedIn?: boolean
  projects?: ResearchProjectChoice[]
  publishErrors?: ResearchError[]
  waitForProjects?: boolean
  waitForFirstPreview?: boolean
}
type Calls = {
  requestCode: string[]
  verifyCode: string[]
  projects: string[]
  previews: Array<{ flow: string; meeting: string; projectId: string; content: ResearchContent }>
  publish: Array<{ flow: string; preview: string }>
  close: string[]
  signOut: string[]
}
type Fixture = { calls: Calls; releaseProjects?: () => void; releasePreview?: () => void }

const getCalls = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { researchFixture: Fixture }).researchFixture.calls)

/** Use the actual renderer, preload bridge and local note without contacting a research server. */
async function launch(scenario?: Scenario) {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-research-'))
  let app: ElectronApplication | undefined
  const dispose = async () => {
    await app?.close()
    rmSync(userData, { recursive: true, force: true })
  }
  try {
    app = await electron.launch({
      args: [join(import.meta.dirname, '../out/main/index.js')],
      env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData },
    })
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    await app.evaluate(({ ipcMain }, options) => {
      const state = globalThis as unknown as { __fake__: { manyMeetings(o: { n: number; clean: boolean }): void }; researchFixture: Fixture }
      state.__fake__.manyMeetings({ n: 1, clean: true })
      if (!options) return
      const { scenario, project, title, text, code } = options
      const projects = scenario.projects ?? [project]
      const calls: Calls = { requestCode: [], verifyCode: [], projects: [], previews: [], publish: [], close: [], signOut: [] }
      state.researchFixture = { calls }
      let signedIn = scenario.signedIn ?? false
      let flowNumber = 0
      const handlers: Record<string, Parameters<typeof ipcMain.handle>[1]> = {
        status: () => true,
        open: () => ({ ok: true, value: { flowId: `flow-${++flowNumber}`, signedIn } }),
        close: (_event, flow: string) => { calls.close.push(flow) },
        'request-code': (_event, _flow, email: string) => { calls.requestCode.push(email); return { ok: true } },
        'verify-code': (_event, _flow, entered: string) => {
          calls.verifyCode.push(entered)
          if (entered !== code) return { ok: false, error: 'code' }
          signedIn = true
          return { ok: true }
        },
        projects: async (_event, flow: string) => {
          calls.projects.push(flow)
          if (scenario.waitForProjects) await new Promise<void>(resolve => { state.researchFixture.releaseProjects = resolve })
          return { ok: true, value: projects }
        },
        preview: async (_event, flow: string, meeting: string, projectId: string, content: ResearchContent) => {
          calls.previews.push({ flow, meeting, projectId, content })
          const number = calls.previews.length
          if (scenario.waitForFirstPreview && number === 1) await new Promise<void>(resolve => { state.researchFixture.releasePreview = resolve })
          const chosen = projects.find(project => project.id === projectId)
          return chosen ? { ok: true, value: { id: `preview-${number}`, title, text, project: chosen } } : { ok: false, error: 'access' }
        },
        publish: (_event, flow: string, preview: string) => {
          calls.publish.push({ flow, preview })
          const error = scenario.publishErrors?.shift()
          return error ? { ok: false, error } : { ok: true }
        },
        'sign-out': (_event, flow: string) => { calls.signOut.push(flow); signedIn = false },
      }
      for (const [action, handler] of Object.entries(handlers)) {
        const channel = `research:${action}`
        ipcMain.removeHandler(channel)
        ipcMain.handle(channel, handler)
      }
    }, scenario && { scenario, project, title, text, code })
    await page.reload()
    await page.getByTestId('past-note').click()
    await expect(page.getByTestId('note-enhanced')).toBeVisible()
    const id = (await page.evaluate(() => window.yogurt.nav.current())).slice('/note/'.length)
    return { app, page, id, dispose }
  } catch (error) {
    await dispose()
    throw error
  }
}

async function openDialog(page: Page) {
  await page.getByTestId('share-button').click()
  await page.getByTestId('share-publish').click()
  await expect(page.getByTestId('research-publish-dialog')).toBeVisible()
}

async function previewSummary(page: Page) {
  await page.getByTestId('research-project').selectOption(project.id)
  await page.getByTestId('research-content').selectOption('summary')
  await page.getByTestId('research-preview-button').click()
  await expect(page.getByTestId('research-preview-title')).toHaveText(title)
}

test('research publication is hidden when unconfigured', async () => {
  const { page, dispose } = await launch()
  try {
    await page.getByTestId('share-button').click()
    await expect(page.getByTestId('share-menu')).toBeVisible()
    await expect(page.getByTestId('share-publish')).toHaveCount(0)
  } finally { await dispose() }
})

test('keyboard sign-in and explicit preview precede publication, and a network retry reuses it', async () => {
  const { app, page, id, dispose } = await launch({ publishErrors: ['network'] })
  try {
    const share = page.getByTestId('share-button')
    await share.focus()
    await share.press('Enter')
    await page.keyboard.press('End')
    await expect(page.getByTestId('share-publish')).toBeFocused()
    await page.keyboard.press('Enter')
    const dialog = page.getByTestId('research-publish-dialog')
    const address = page.getByTestId('research-email')
    await expect(address).toBeFocused()
    await address.fill(email)
    await address.press('Enter')
    const passcode = page.getByTestId('research-code')
    await expect(passcode).toBeFocused()
    await passcode.fill('000000')
    await passcode.press('Enter')
    await expect(page.getByTestId('research-error')).toBeVisible()
    await passcode.fill(code)
    await passcode.press('Enter')

    await previewSummary(page)
    await expect(dialog.getByRole('region', { name: 'Text to publish' })).toBeFocused()
    await expect(page.getByTestId('research-preview-text')).toHaveText(text)
    await expect(page.getByTestId('research-preview-text').locator('em')).toHaveCount(0)
    await expect(dialog).toContainText(/visible.*Credit workbench/i)
    expect(await getCalls(app)).toMatchObject({
      requestCode: [email], verifyCode: ['000000', code],
      previews: [{ flow: 'flow-1', meeting: id, projectId: project.id, content: 'summary' }], publish: [],
    })

    await page.getByTestId('research-publish-button').click()
    await expect(page.getByTestId('research-error')).toBeVisible()
    await expect(page.getByTestId('research-preview-title')).toHaveText(title)
    await page.getByRole('button', { name: 'Try publishing again' }).click()
    await expect(page.getByTestId('research-success')).toContainText(project.name)
    expect((await getCalls(app)).publish).toEqual([
      { flow: 'flow-1', preview: 'preview-1' }, { flow: 'flow-1', preview: 'preview-1' },
    ])
    await page.getByTestId('research-close').click()
    await expect(dialog).toBeHidden()
    await expect(share).toBeFocused()
    expect((await getCalls(app)).close).toEqual(['flow-1'])
  } finally { await dispose() }
})

test('a concurrent change requires a fresh project read, preview and confirmation', async () => {
  const { app, page, dispose } = await launch({ signedIn: true, publishErrors: ['conflict'] })
  try {
    await openDialog(page)
    await previewSummary(page)
    await page.getByTestId('research-publish-button').click()
    await expect(page.getByTestId('research-error')).toBeVisible()
    await page.getByRole('button', { name: 'Preview again' }).click()
    await expect(page.getByTestId('research-preview-text')).toBeHidden()
    await expect.poll(async () => (await getCalls(app)).projects).toEqual(['flow-1', 'flow-1'])
    expect((await getCalls(app)).publish).toHaveLength(1)
    await previewSummary(page)
    expect((await getCalls(app)).publish).toHaveLength(1)
    await page.getByTestId('research-publish-button').click()
    await expect(page.getByTestId('research-success')).toContainText(project.name)
    expect((await getCalls(app)).publish.map(call => call.preview)).toEqual(['preview-1', 'preview-2'])
  } finally { await dispose() }
})

test('project loading, read-only access and sign-out never prepare or publish a meeting', async () => {
  const { app, page, dispose } = await launch({ signedIn: true, projects: [], waitForProjects: true })
  try {
    await openDialog(page)
    await expect(page.getByTestId('research-status')).toContainText(/loading/i)
    await expect.poll(async () => (await getCalls(app)).projects).toEqual(['flow-1'])
    await app.evaluate(() => (globalThis as unknown as { researchFixture: Fixture }).researchFixture.releaseProjects?.())
    await expect(page.getByTestId('research-publish-dialog')).toContainText(/(owner|editor)/i)
    await expect(page.getByTestId('research-publish-button')).toHaveCount(0)
    await page.getByTestId('research-sign-out').click()
    await expect(page.getByTestId('research-email')).toBeFocused()
    expect(await getCalls(app)).toMatchObject({ previews: [], publish: [], signOut: ['flow-1'] })
  } finally { await dispose() }
})

test('changing content while preparation is pending discards the previous preview', async () => {
  const duplicate = { id: 'alternate-project-8f72f9e1', name: project.name }
  const { app, page, dispose } = await launch({ signedIn: true, waitForFirstPreview: true, projects: [project, duplicate] })
  try {
    await openDialog(page)
    const projects = page.getByTestId('research-project')
    await expect(projects.locator('option[value]:not([value=""])')).toHaveText([
      `${project.id.slice(-8)} · ${project.name}`, `${duplicate.id.slice(-8)} · ${duplicate.name}`,
    ])
    await projects.selectOption(duplicate.id)
    const selection = page.getByTestId('research-content')
    const review = page.getByTestId('research-preview-button')
    await selection.selectOption('summary')
    await review.click()
    await expect.poll(async () => (await getCalls(app)).previews).toHaveLength(1)
    await selection.selectOption('transcript')
    await app.evaluate(() => (globalThis as unknown as { researchFixture: Fixture }).researchFixture.releasePreview?.())
    await expect(review).toBeEnabled()
    await expect(page.getByTestId('research-preview-text')).toHaveCount(0)
    await review.click()
    await expect(page.getByTestId('research-preview-title')).toHaveText(title)
    await expect(page.getByTestId('research-publish-dialog')).toContainText(`${duplicate.id.slice(-8)} · ${duplicate.name}`)
    const calls = await getCalls(app)
    expect(calls.previews.map(call => call.content)).toEqual(['summary', 'transcript'])
    expect(calls.previews.map(call => call.projectId)).toEqual([duplicate.id, duplicate.id])
    expect(calls.publish).toEqual([])
  } finally { await dispose() }
})
