import { expect, test, type Page } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { RESUME_FILENAME } from '../../src/config/resume'

function cameraState(page: Page) {
  return page.evaluate(async () => {
    await new Promise(requestAnimationFrame)
    return (window as Window & { __rigDebug?: { target: number; phase: string; pos: number[] } })
      .__rigDebug
  })
}

test.use({ viewport: { width: 1280, height: 720 }, locale: 'en-US' })

for (const action of ['clicking a card', 'downloading the PDF'] as const) {
  test(`keeps the résumé open after ${action}`, async ({ page }) => {
    await page.goto('/?stop=CV')
    const cv = page.locator('.cv')
    const activeItem = page.locator('.menu__link[aria-current="true"]')
    await expect(activeItem).toHaveText('Résumé')
    // A click during typing only completes the line. Wait for the last words.
    await expect(page.getByRole('note')).toContainText("the printer's on you.", {
      useInnerText: true,
      timeout: 30_000,
    })
    const before = await cameraState(page)
    expect(before).toMatchObject({ phase: 'parked' })

    if (action === 'clicking a card') {
      await cv.locator('.cv__card').first().click()
    } else {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        cv.locator('.cv__download').click(),
      ])
      expect(download.suggestedFilename()).toBe(RESUME_FILENAME.en)
      const pdf = await readFile(await download.path())
      expect(pdf.subarray(0, 5).toString()).toBe('%PDF-')
    }

    const after = await cameraState(page)
    expect(after).toEqual(before)
    await expect(cv).toBeVisible()
    await expect(activeItem).toHaveText('Résumé')
  })
}
