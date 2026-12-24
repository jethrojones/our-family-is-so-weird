import { test, expect } from '@playwright/test'

test('an extra relative, split votes, a win at seven and a fresh lobby', async ({ browser, baseURL }) => {
  const pages = []
  try {
    const open = async (url, viewport) => {
      const page = await browser.newPage({ viewport })
      pages.push(page)
      page.on('pageerror', (err) => {
        throw err
      })
      await page.goto(new URL(url, baseURL).href)
      return page
    }
    const host = await open('/', { width: 1024, height: 768 })
    await host.getByTestId('host').click()
    const code = (await host.getByTestId('room-code').innerText()).trim()
    const players = []
    const names = ['Jo', 'Max', 'Kit']
    for (const person of names) {
      const p = await open('/?join=' + code, { width: 360, height: 780 })
      players.push(p)
      await p.locator('#name').fill(person)
      await p.getByTestId('join').click()
      await expect(p.locator('h1')).toContainText(person)
    }
    await expect(host.getByTestId('start')).toBeEnabled()
    await host.getByTestId('start').click()
    for (let i = 0; i < 8; i++) {
      const judge = players[i % 3]
      await judge.locator('#prompt').fill('Card ' + (i + 1))
      await judge.getByTestId('open').click()
      if (!i) {
        await judge.locator('[data-action=add]').click()
        await judge.locator('#extra').fill('Uncle Lou')
        await judge.getByRole('button', { name: 'Add', exact: true }).click()
      }
      const winner = i ? 'Kit' : 'Uncle Lou'
      await Promise.all(
        players.map(async (p, j) => {
          await p.getByRole('button', { name: j === 2 ? 'Jo' : winner, exact: true }).click()
          if (!i && j === 2) await p.locator('#story').fill('The runner-up story')
          await p.getByTestId('vote').click()
          await expect(p.locator('.locked')).toBeVisible()
        }),
      )
      await expect(judge.locator('.progress')).toContainText('3 of 3')
      await judge.getByTestId('reveal').click()
      await expect(host.locator('.winner h2')).toHaveText(winner)
      if (!i) await expect(host.locator('.runner')).toContainText('The runner-up story')
      const preview = host.getByText(/Next judge/i)
      if (i < 7) await expect(preview).toContainText(names[(i + 1) % names.length])
      else await expect(preview).toHaveCount(0)
      await judge.getByTestId('done').click()
    }
    await expect(host.locator('h1')).toContainText('Kit wins')
    await expect(host.locator('.pile').filter({ hasText: 'Uncle Lou' })).toContainText('Card 1')
    await expect(host.locator('.pile').filter({ hasText: 'Kit' })).toContainText('Card 8')
    host.once('dialog', (dialog) => dialog.accept())
    await host.getByTestId('reset').click()
    await expect(host.getByTestId('start')).toBeEnabled()
  } finally {
    await Promise.all(pages.map((p) => p.close()))
  }
})
