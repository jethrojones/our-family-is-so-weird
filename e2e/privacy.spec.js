import { test, expect } from '@playwright/test'

test('cross-origin requests fail and room secrets never reach another browser', async ({
  page,
  request,
  baseURL,
}) => {
  const origin = new URL(baseURL).origin
  const bad = await request.post('/api/rooms', { headers: { Origin: 'https://unrelated.invalid' }, data: {} })
  expect(bad.status()).toBe(403)
  await page.goto('/')
  const checked = await page.evaluate(async () => {
    const post = async (path, data) =>
      (
        await fetch('/api/rooms' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
      ).json()
    const { code, token } = await post('', {})
    const { token: playerToken } = await post('/' + code + '/join', { name: 'Pat' })
    async function inspect(key) {
      const url = location.origin.replace(/^http/, 'ws') + '/api/rooms/' + code + '/ws'
      return new Promise((resolve, reject) => {
        const ws = new WebSocket(url)
        const timer = setTimeout(() => {
          ws.close()
          reject(new Error('Room did not answer'))
        }, 8000)
        ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token: key }))
        ws.onmessage = (evt) => {
          clearTimeout(timer)
          const msg = JSON.parse(evt.data)
          resolve({
            role: msg.me === 'host' ? 'host' : 'player',
            leak: evt.data.includes(token) || evt.data.includes(playerToken),
          })
          ws.close()
        }
        ws.onclose = (evt) => {
          clearTimeout(timer)
          resolve({ closed: evt.code })
        }
      })
    }
    return [await inspect('invalid'), await inspect(token), await inspect(playerToken)]
  })
  expect(checked).toEqual([{ closed: 4001 }, { role: 'host', leak: false }, { role: 'player', leak: false }])
  expect(new URL(page.url()).origin).toBe(origin)
})
