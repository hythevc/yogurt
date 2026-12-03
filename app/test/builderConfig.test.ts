import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { APP_ID, DESKTOP_NAME, PRODUCT_HOME, PRODUCT_NAME, UPDATE_FEED } from '../src/shared/product'

// Windows checks the file out with CRLF line endings
const config = readFileSync(join(__dirname, '../electron-builder.yml'), 'utf8').replaceAll('\r\n', '\n')

it('uninstalling on Windows never deletes the profile: it holds every meeting', () => {
  expect(config).toMatch(/^nsis:\n(?:  .*\n)*  deleteAppDataOnUninstall: false$/m)
  expect(config).not.toMatch(/deleteAppDataOnUninstall: true/)
})

it('Windows and Linux builds have fixed file names, like the Mac one', () => {
  for (const os of ['mac', 'windows', 'linux']) expect(config).toContain('artifactName: ${productName}-' + os + '-${arch}.${ext}')
  expect(PRODUCT_NAME).toBe('CallTale')
})

it('keeps the packaged desktop identity and GitHub feed in sync with the runtime', () => {
  expect(config).toContain(`appId: ${APP_ID}\n`)
  expect(config).toContain(`executableName: ${DESKTOP_NAME.replace(/\.desktop$/, '')}\n`)
  expect(config).toContain(`publish:\n  provider: ${UPDATE_FEED.provider}\n  owner: ${UPDATE_FEED.owner}\n  repo: ${UPDATE_FEED.repo}\n  releaseType: ${UPDATE_FEED.releaseType}\n`)
  expect(PRODUCT_HOME).toBe(`https://github.com/${UPDATE_FEED.owner}/${UPDATE_FEED.repo}`)
  expect(readFileSync(join(__dirname, '../native/yogurt-mcp/main.swift'), 'utf8')).toContain(`"-b", "${APP_ID}"`)
})

it("only Windows and Linux carry the colour tray icons (the Mac's package keeps its own files)", () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  for (const os of ['win', 'linux']) expect(block(os)).toContain('filter: ["tray-color*.png", "tray-recording*.png"]')
  expect(config.split(/^win:$/m)[0]).not.toContain('tray-color')
})

it("only Windows and Linux carry the speed check's clip: a Mac never times its speech model", () => {
  const block = (name: string) => config.match(new RegExp(`^${name}:\\n((?:  .*\\n|\\n)*)`, 'm'))?.[1] ?? ''
  for (const os of ['win', 'linux']) expect(block(os)).toContain('{ from: resources/speed, to: speed }')
  expect(config.split(/^win:$/m)[0]).not.toContain('resources/speed')
})

it('the Linux build starts through the launcher that picks X11 on Wayland (#8)', () => {
  expect(config).toMatch(/^afterPack: scripts\/linux-launcher\.cjs$/m)
})
