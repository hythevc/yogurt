// a default import, so plain Node (local recording checks) can load this file too
import electron from 'electron'
import { join } from 'node:path'
import { PRODUCT_NAME } from '../shared/product'

/** Use the CallTale profile in dev and packaged builds. Tests can pass an explicit profile. */
export const userDataDir = (): string => process.env.YOGURT_USER_DATA ?? join(electron.app.getPath('appData'), PRODUCT_NAME)

/** Test mode: stand-ins for everything that needs a model, the microphone or a calendar */
export const isFake = (): boolean => process.env.YOGURT_FAKE === '1'
