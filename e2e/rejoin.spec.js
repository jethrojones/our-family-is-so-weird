import { expect, test } from '@playwright/test'

const tablet = { width: 1024, height: 768 }
const phone = { width: 390, height: 844 }
const players = ['Ava', 'Ben', 'Cat']
const latePlayer = 'Drew'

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

async function vote(page, target) {
  const choice = page.getByRole('button', { name: target, exact: true })
  await expect(choice).toBeVisible()
  await choice.click()
  await expect(page.getByTestId('vote')).toBeEnabled()
  await page.getByTestId('vote').click()
  await expect(page.locator('.locked')).toBeVisible()
}

async function assertNoBallot(page) {
  await expect(page.getByTestId('vote')).toHaveCount(0)
  await expect(page.locator('#voteForm')).toHaveCount(0)
  await expect(page.locator('[data-action="select"]')).toHaveCount(0)
}

async function inviteCode(page) {
  return page.locator('#invite-room').evaluate((element) => {
    const value = element instanceof HTMLInputElement ? element.value : element.textContent
    return value.trim()
  })
}

test('late join and approved rejoin preserve the seat and vote', async ({ browser, baseURL }) => {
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

    // The host can open the invite after the game starts and reuse the displayed room code.
    await host.page.locator('#invite').click()
    const inviteDialog = host.page.locator('#invite-dialog')
    await expect(inviteDialog).toBeVisible()
    await expect(host.page.locator('#invite-qr')).toBeVisible()
    await expect(host.page.locator('#invite-room')).toBeVisible()
    const invitedCode = await inviteCode(host.page)
    expect(invitedCode).toBe(code)
    await host.page.keyboard.press('Escape')

    const judge = joined[0]
    const returningVoter = joined[1]
    const otherVoter = joined[2]
    await judge.page.locator('#prompt').fill('A late arrival')
    await judge.page.getByTestId('open').click()

    const late = await joinPlayer(browser, contexts, baseURL, invitedCode, latePlayer)

    // A late joiner receives the current ballot and is a normal selectable player.
    await expect(late.page.getByRole('button', { name: 'Cat', exact: true })).toBeVisible()
    await expect(otherVoter.page.getByRole('button', { name: latePlayer, exact: true })).toBeVisible()

    await vote(late.page, 'Cat')
    await vote(judge.page, 'Cat')
    await vote(otherVoter.page, 'Cat')
    await expect(host.page.locator('.progress')).toContainText('3 of 4')

    // Ben locks a vote before losing the original browser credential.
    await vote(returningVoter.page, 'Cat')
    await expect(host.page.locator('.progress')).toContainText('4 of 4')
    const rosterBeforeReturn = await host.page.locator('.scores .score').allTextContents()
    expect(rosterBeforeReturn).toHaveLength(4)
    await returningVoter.context.close()
    await expect(host.page.locator('.scores')).toContainText('offline')

    const denied = await joinPlayer(browser, contexts, baseURL, invitedCode, returningVoter.name)
    await expect(denied.page.getByTestId('request-return')).toBeVisible()
    await assertNoBallot(denied.page)
    await denied.page.getByTestId('request-return').click()
    await expect(host.page.getByTestId('allow-return')).toBeVisible()
    await expect(host.page.getByTestId('deny-return')).toBeVisible()
    await host.page.getByTestId('deny-return').click()
    await expect(denied.page.locator('#game')).toContainText('declined')
    await expect(host.page.getByTestId('allow-return')).toHaveCount(0)
    await assertNoBallot(denied.page)
    await denied.context.close()

    const restored = await joinPlayer(browser, contexts, baseURL, invitedCode, returningVoter.name)
    await expect(restored.page.getByTestId('request-return')).toBeVisible()
    await assertNoBallot(restored.page)
    await restored.page.getByTestId('request-return').click()
    await expect(host.page.getByTestId('allow-return')).toBeVisible()
    await expect(host.page.getByTestId('deny-return')).toBeVisible()
    const number = await restored.page.locator('.return-number').innerText()
    await expect(host.page.locator('.return-request')).toContainText(number)
    await expect(otherVoter.page.locator('.return-request')).toHaveCount(0)
    await host.page.getByTestId('allow-return').click()

    await expect(restored.page.locator('.locked')).toBeVisible()
    await expect(host.page.locator('.scores')).not.toContainText('offline')
    const rosterAfterReturn = await host.page.locator('.scores .score').allTextContents()
    expect(rosterAfterReturn).toEqual(rosterBeforeReturn)
    await expect(host.page.locator('.scores .score')).toHaveCount(4)
    await expect(host.page.locator('.scores .score').filter({ hasText: returningVoter.name })).toHaveCount(1)

    await expect(judge.page.getByTestId('reveal')).toBeEnabled()
    await judge.page.getByTestId('reveal').click()
    await expect(host.page.locator('.winner h2')).toHaveText('Cat')
  } finally {
    await Promise.all(contexts.map((context) => context.close()))
  }
})
