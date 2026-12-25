import { expect, test } from '@playwright/test'

const tablet = { width: 1024, height: 768 }
const phone = { width: 390, height: 844 }
const players = ['Ava', 'Ben', 'Cat', 'Drew']

async function openPage(browser, contexts, url, viewport) {
  const context = await browser.newContext({ viewport })
  contexts.push(context)
  const page = await context.newPage()
  page.on('pageerror', (error) => {
    throw error
  })
  await page.goto(url)
  return { context, page }
}

async function joinPlayer(browser, contexts, baseURL, code, name) {
  const joinUrl = new URL(`/?join=${encodeURIComponent(code)}`, baseURL).toString()
  const player = await openPage(browser, contexts, joinUrl, phone)
  await expect(player.page.locator('#joinForm')).toBeVisible()
  await player.page.locator('#name').fill(name)
  await player.page.getByTestId('join').click()
  await expect(player.page.locator('#joinForm')).toHaveCount(0)
  return { ...player, name }
}

async function vote(page, target, story) {
  const choice = page.getByRole('button', { name: target, exact: true })
  await expect(choice).toBeVisible()
  await choice.click()
  await page.locator('#story').fill(story)
  await expect(page.getByTestId('vote')).toBeEnabled()
  await page.getByTestId('vote').click()
  await expect(page.locator('.locked')).toBeVisible()
}

async function confirmAction(page, button, expectedMessage, accept) {
  const dialogPromise = page.waitForEvent('dialog').then(async (dialog) => {
    expect(dialog.type()).toBe('confirm')
    if (expectedMessage) expect(dialog.message()).toContain(expectedMessage)
    if (accept) await dialog.accept()
    else await dialog.dismiss()
  })
  await button.click()
  await dialogPromise
}

test('host can end voting and remove an offline player without losing their ballot', async ({
  browser,
  baseURL,
}) => {
  const contexts = []

  try {
    const host = await openPage(browser, contexts, baseURL, tablet)
    await host.page.getByTestId('host').click()
    await expect(host.page.getByTestId('room-code')).toBeVisible()

    const code = (await host.page.getByTestId('room-code').innerText()).trim()
    expect(code).toMatch(/^[A-Z0-9]{6}$/)

    const joined = []
    for (const name of players) joined.push(await joinPlayer(browser, contexts, baseURL, code, name))

    await expect(host.page.getByTestId('start')).toBeEnabled()
    await host.page.getByTestId('start').click()

    const [judge, ben, cat, drew] = joined
    await judge.page.locator('#prompt').fill('The first card')
    await judge.page.getByTestId('open').click()

    // Ending is a host-only control; players, including the judge, must not see it.
    await expect(host.page.getByTestId('end-voting')).toBeVisible()
    for (const player of joined) await expect(player.page.getByTestId('end-voting')).toHaveCount(0)

    const catStory = 'CAT_LOCKED_STORY'
    await vote(ben.page, 'Drew', 'BEN_LOCKED_STORY')
    await vote(cat.page, 'Drew', catStory)
    await expect(host.page.locator('.progress')).toContainText('2 of 4')

    // Outstanding ballots require confirmation, and cancelling leaves voting intact.
    await confirmAction(host.page, host.page.getByTestId('end-voting'), 'haven’t voted', false)
    await expect(host.page.getByTestId('end-voting')).toBeVisible()
    await expect(host.page.locator('.winner')).toHaveCount(0)

    await cat.context.close()
    await expect(host.page.locator('.scores .score').filter({ hasText: 'Cat' })).toContainText('offline')

    const catRow = host.page.locator('.scores .score').filter({ hasText: 'Cat' })
    await expect(catRow.getByTestId('kick')).toBeVisible()
    for (const name of ['Ava', 'Ben', 'Drew']) {
      await expect(
        host.page.locator('.scores .score').filter({ hasText: name }).getByTestId('kick'),
      ).toHaveCount(0)
    }

    // The host must confirm the removal of the disconnected voter.
    await confirmAction(host.page, catRow.getByTestId('kick'), 'Cat', true)
    await expect(catRow).toHaveCount(0)
    await expect(host.page.locator('.progress')).toContainText('1 saved vote')

    await confirmAction(host.page, host.page.getByTestId('end-voting'), 'haven’t voted', true)
    await expect(host.page.locator('.winner h2')).toHaveText('Drew')
    await expect(host.page.locator('.winner .result-line')).toContainText('2 votes')
    await expect(host.page.locator('blockquote').filter({ hasText: catStory })).toBeVisible()

    // The judge can finish the revealed round even though they never cast a ballot.
    await expect(judge.page.getByTestId('done')).toBeEnabled()
    await judge.page.getByTestId('done').click()
    await expect(ben.page.getByTestId('open')).toBeVisible()

    // The removed player is absent from the next ballot, while the game continues.
    await ben.page.locator('#prompt').fill('The second card')
    await ben.page.getByTestId('open').click()
    for (const player of [judge, ben, drew]) {
      await expect(player.page.locator('.picks button')).toHaveCount(3)
      await expect(player.page.getByRole('button', { name: 'Cat', exact: true })).toHaveCount(0)
    }

    // The original name is reserved. Only a new, approved request restores it.
    const returning = await joinPlayer(browser, contexts, baseURL, code, 'Cat')
    await returning.page.getByTestId('request-return').click()
    await expect(host.page.locator('.return-request')).toContainText('Cat')
    await expect(returning.page.getByTestId('vote')).toHaveCount(0)
    await host.page.getByTestId('allow-return').click()
    await expect(returning.page.locator('.picks button')).toHaveCount(4)
    await expect(host.page.locator('.scores .score').last()).toContainText('Cat')
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})
