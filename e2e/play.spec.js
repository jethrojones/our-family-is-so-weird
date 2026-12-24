import { expect, test } from '@playwright/test'

const tablet = { width: 1180, height: 820 }
const phone = { width: 390, height: 844 }
const players = ['Ava', 'Ben', 'Cat']

async function joinRoom(browser, joinUrl, name) {
  const context = await browser.newContext({
    viewport: phone,
    isMobile: true,
  })
  const page = await context.newPage()
  await page.goto(joinUrl)
  await expect(page.locator('#name')).toBeVisible()
  await page.locator('#name').fill(name)
  await page.getByTestId('join').click()
  await expect(page.locator('h1')).toContainText(name)
  return { context, name, page }
}

async function fillOptional(page, selector, value) {
  const field = page.locator(selector)
  if ((await field.count()) === 0) return false
  if (!(await field.isEditable().catch(() => false))) return false
  await field.fill(value)
  return true
}

async function assertNoPhoneOverflow(page) {
  const dimensions = await page.evaluate(() => ({
    clientWidth: document.documentElement.clientWidth,
    scrollWidth: document.documentElement.scrollWidth,
  }))
  expect(
    dimensions.scrollWidth,
    `phone layout overflows horizontally (${dimensions.scrollWidth}px > ${dimensions.clientWidth}px)`,
  ).toBeLessThanOrEqual(dimensions.clientWidth)
}

async function vote(page, target, story) {
  const choice = page.getByRole('button', { name: target, exact: true })
  await expect(choice).toBeVisible()
  await choice.click()
  await fillOptional(page, '#story', story)
  await page.getByTestId('vote').click()
}

async function assertSafeText(page, marker) {
  await expect(page.getByText(marker, { exact: false })).toBeVisible()
  await expect(page.locator('img[onerror]')).toHaveCount(0)
  await expect(page.locator('script:not([src])')).toHaveCount(0)
  expect(await page.evaluate(() => window.__familyWeirdXss)).toBeUndefined()
}

test('host and three phones can complete two rounds', async ({ browser, baseURL }) => {
  const contexts = []
  const dialogs = []
  const maliciousMarker = 'SAFE_PROMPT_MARKER'
  const maliciousPrompt = `${maliciousMarker} <img src=x onerror="window.__familyWeirdXss=1">`
  const firstRoundStories = {
    Ava: 'AVA_STORY_MARKER',
    Ben: 'BEN_STORY_MARKER',
    Cat: 'CAT_STORY_MARKER',
  }
  const secondRoundStories = {
    Ava: 'AVA_SECOND_STORY',
    Ben: 'BEN_SECOND_STORY',
    Cat: 'CAT_SECOND_STORY',
  }

  try {
    const hostContext = await browser.newContext({ viewport: tablet })
    contexts.push(hostContext)
    const host = await hostContext.newPage()

    for (const page of [host]) {
      page.on('dialog', async (dialog) => {
        dialogs.push(dialog.message())
        await dialog.dismiss()
      })
    }

    await host.goto('/')
    await expect(host.getByTestId('host')).toBeVisible()
    await host.getByTestId('host').click()
    await expect(host.getByTestId('room-code')).toBeVisible()

    const joinCode = (await host.getByTestId('room-code').innerText()).trim()
    expect(joinCode).toMatch(/^[A-Z0-9]{6}$/)
    const joinUrl = new URL(`/?join=${encodeURIComponent(joinCode)}`, baseURL).toString()
    expect(new URL(joinUrl).pathname).toBe('/')
    expect(new URL(joinUrl).searchParams.get('join')).toBe(joinCode)

    const phones = []
    for (const name of players) {
      const player = await joinRoom(browser, joinUrl, name)
      contexts.push(player.context)
      phones.push(player)
      player.page.on('dialog', async (dialog) => {
        dialogs.push(dialog.message())
        await dialog.dismiss()
      })
      await assertNoPhoneOverflow(player.page)
    }

    const [judge, ben, cat] = phones
    await expect(host.getByTestId('start')).toBeEnabled()
    await expect(host.locator('[data-action="up"], [data-action="down"]')).toHaveCount(0)
    await expect(host.getByTestId('remove')).toHaveCount(3)
    await expect(host.locator('li').filter({ hasText: 'Ava' })).toContainText('First judge')
    await expect(host.locator('#game')).not.toContainText(/youngest|seating order/i)
    await expect(ben.page.locator('#game')).not.toContainText(/youngest|seating order/i)
    await host.getByTestId('start').click()

    // A reload during the waiting state exercises the phone's room reconnect path.
    await cat.page.reload()

    await expect(judge.page.getByTestId('open')).toBeVisible()
    await fillOptional(judge.page, '#prompt', maliciousPrompt)
    await judge.page.getByTestId('open').click()

    for (const player of phones) {
      await assertNoPhoneOverflow(player.page)
      await assertSafeText(player.page, maliciousMarker)
    }

    // Everyone votes for Ben, so the first-round winner is deterministic.
    for (const player of phones) {
      await vote(player.page, 'Ben', firstRoundStories[player.name])
    }

    await expect(judge.page.getByTestId('reveal')).toBeEnabled()
    await expect(judge.page.locator('.progress')).toContainText('3 of 3')
    await expect(host.locator('.progress')).toContainText('3 of 3')
    const hostBeforeReveal = await host.locator('body').innerText()
    expect(hostBeforeReveal).toContain('3 of 3 votes in')
    await expect(host.locator('article.winner, article.runner, blockquote')).toHaveCount(0)
    for (const story of Object.values(firstRoundStories)) {
      expect(hostBeforeReveal).not.toContain(story)
    }

    await judge.page.getByTestId('reveal').click()
    await expect(host.locator('article.winner')).toContainText('Ben')
    for (const story of Object.values(firstRoundStories)) {
      await expect(host.locator('blockquote').filter({ hasText: story })).toBeVisible()
    }

    await expect(host.getByText(/Next judge.*Ben/i)).toBeVisible()
    await expect(ben.page.getByText(/You.re the next judge/i)).toBeVisible()
    await judge.page.getByTestId('spotlight').first().click()
    await expect(host.locator('.feature blockquote')).toHaveCount(1)
    await judge.page.getByRole('button', { name: 'Show all stories' }).click()
    await expect(host.locator('.winner blockquote')).toHaveCount(3)

    for (const nonJudge of [ben, cat]) {
      const done = nonJudge.page.getByTestId('done')
      if ((await done.count()) > 0) await expect(done).toBeDisabled()
    }

    await expect(judge.page.getByTestId('done')).toBeEnabled()
    await judge.page.getByTestId('done').click()

    // The app gives the second player to join the next turn.
    await expect(ben.page.getByTestId('open')).toBeVisible()
    await fillOptional(ben.page, '#prompt', 'SECOND_ROUND_TIE_PROMPT')
    await ben.page.getByTestId('open').click()

    // One vote per player creates a three-way tie for the judge to break.
    const secondRoundVotes = { Ava: 'Ava', Ben: 'Ben', Cat: 'Cat' }
    for (const player of phones) {
      await vote(player.page, secondRoundVotes[player.name], secondRoundStories[player.name])
    }

    await expect(ben.page.getByTestId('reveal')).toBeEnabled()
    await expect(ben.page.locator('.progress')).toContainText('3 of 3')
    await ben.page.getByTestId('reveal').click()
    const tieChoices = ben.page.getByTestId('choose')
    await expect(tieChoices).toHaveCount(3)
    await expect(tieChoices.filter({ hasText: 'Ava' })).toBeVisible()
    await tieChoices.filter({ hasText: 'Ava' }).click()

    await expect(host.locator('article.winner')).toContainText('Ava')
    for (const story of Object.values(secondRoundStories)) {
      await expect(host.locator('blockquote').filter({ hasText: story })).toBeVisible()
    }
    await expect(host.getByText(/Next judge.*Cat/i)).toBeVisible()
    // If the next phone disconnects, the preview and actual handoff should agree.
    await cat.page.close()
    await expect(host.getByText(/Next judge.*Ava/i)).toBeVisible()
    await expect(judge.page.getByText(/You.re the next judge/i)).toBeVisible()
    await ben.page.getByTestId('done').click()
    await expect(judge.page.getByTestId('open')).toBeVisible()
    expect(dialogs).toEqual([])
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})
