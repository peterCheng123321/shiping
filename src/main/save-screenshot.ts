import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { settings, screenshotSaveDir } from './settings'

function timestamp(): string {
  const now = new Date()
  const pad = (n: number, len = 2) => String(n).padStart(len, '0')
  const date = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
  const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  return `${date}_${time}`
}

export async function saveScreenshotToDisk(readPng: () => Buffer): Promise<void> {
  if (!settings.screenshotAutoSave) return

  const dir = screenshotSaveDir()
  const base = timestamp()
  try {
    await mkdir(dir, { recursive: true })
    const png = readPng()
    // Consecutive captures can finish within one second, including across launches.
    for (let index = 1; ; index++) {
      const name = index === 1 ? base : `${base}_${index}`
      try {
        await writeFile(join(dir, `${name}.png`), png, { flag: 'wx' })
        return
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
  } catch (error) {
    console.error('Failed to save screenshot:', error)
  }
}
