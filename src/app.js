import morphdom from 'morphdom'
import QRCode from 'qrcode'

const $ = (id) => document.getElementById(id)
const query = new URLSearchParams(location.search)
const host = query.has('host')
const code = (query.get(host ? 'host' : 'join') || '').toUpperCase()
const valid = /^[A-Z0-9]{6}$/.test(code)
const key = 'our-family-is-so-weird:' + (host ? 'host:' : 'join:') + code
const esc = (x) =>
  String(x ?? '').replace(
    /[&<>"']/g,
    (s) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[s],
  )
const joinLink = location.origin + '/?join=' + code
let socket,
  state,
  connected = false,
  retry,
  delay = 750,
  lastError,
  alertTimer,
  busy = false
let selected = '',
  editing = false,
  adding = false,
  qr = '',
  pendingExtra = ''
let drafts = {}
let attempts = 0
let returning = null
let memoryToken = null
function remember(k, token) {
  if (k === key) memoryToken = token
  try {
    if (token) localStorage.setItem(k, token)
    else localStorage.removeItem(k)
    return localStorage.getItem(k) === token
  } catch {
    return false
  }
}
const tokenFor = (k) => {
  try {
    return localStorage.getItem(k) || memoryToken
  } catch {
    return memoryToken
  }
}
const all = () => [...state.players, ...state.extras]
const withHistory = () => [...all(), ...(state.departed || [])]
const who = (id) => withHistory().find((p) => p.id === id)
const name = (id) => esc(who(id)?.name || 'Someone')
const mine = () => state.me === state.judge
const isHost = () => state.me === 'host'
const action = (a, label, more = '', cls = 'primary') =>
  `<button class="${cls}" type="button" data-action="${a}" data-testid="${a}" ${more}>${label}</button>`
const title = (k, t) => `<p class="eyebrow">${k}</p><h1>${t}</h1>`
const portrait = (sizes = '340px', alt = '') =>
  `<img
    class="portrait"
    src="/family-960.webp"
    srcset="/family-600.webp 600w, /family-960.webp 960w, /family-1440.webp 1440w"
    width="1440"
    height="960"
    sizes="${sizes}"
    alt="${alt}"
  />`
const familyPortrait = () => {
  const family = Number(state?.family)
  if (!Number.isInteger(family) || family < 1 || family > 16) return portrait()
  return `<img
    class="portrait family-art"
    src="/families/${String(family).padStart(2, '0')}.webp"
    width="900"
    height="600"
    alt=""
  />`
}
const homePortrait = portrait(
  '(max-width: 730px) 94vw, (max-width: 1600px) 50vw, 780px',
  'A laughing family points at a deadpan terrier in pink sunglasses.',
)
const buttonArrow = '<span aria-hidden="true">→</span>'
const error = (msg) => {
  $('alert').hidden = false
  $('alert').textContent = msg
  clearTimeout(alertTimer)
  alertTimer = setTimeout(() => ($('alert').hidden = true), 5500)
}
function home() {
  return `<section class="home">
    <div class="intro">
      <p class="eyebrow">3+ players &nbsp; / &nbsp; Bring your card deck</p>
      <h1>Our family<br>is <em>so weird!</em></h1>
      <p class="lead">Read a card. Pick a person.<br>Tell the story that proves it.</p>
      <div class="actions">${action('host', 'Host a game ' + buttonArrow)}<a class="button alt" href="/?join=">Join a game</a></div>
      <p class="hint">One shared screen and a phone for each player.</p>
    </div>
    <div class="art">${homePortrait}</div>
  </section>`
}
function entry() {
  if (!valid && host) return lost()
  if (!valid)
    return `<section class="solo">${title('Join a game', 'Room code?')}
    <form id="codeForm"><label for="code">Six characters on the shared screen</label>
    <input id="code" autocapitalize="characters" autocomplete="off" maxlength="6" required pattern="[a-zA-Z0-9]{6}" placeholder="ABC123">
    <button class="primary">Next ${buttonArrow}</button></form></section>`
  if (returning) {
    const label = esc(returning.name)
    return `<section class="solo">${title('Room ' + code, 'Back as ' + label + '?')}
      ${
        returning.number
          ? `<p>Show this number to the host to get your cards and your place back.</p>
           <h2 class="return-number" role="status">${esc(returning.number)}</h2><p>Waiting for approval…</p>`
          : `<p>${esc(returning.reason || 'That name is already in the game. Ask the host to let you back in, or pick another name.')}</p>
           ${action('request-return', returning.waiting ? 'Connecting…' : 'Ask to rejoin', returning.waiting ? 'disabled' : '')}`
      }
      ${action('rename', 'Use a different name', '', 'link')}</section>`
  }
  return `<section class="solo">${title('Room ' + code, 'Who’s playing?')}
  <form id="joinForm"><label for="name">Your name or nickname</label>
  <input id="name" autocomplete="off" autocapitalize="words" required maxlength="24" placeholder="Everyone calls me…">
  <button class="primary" data-testid="join">Join the game ${buttonArrow}</button></form>
  <p class="hint">Your name and any stories you share will be visible to this room.</p><a href="/?join=">Change room</a></section>`
}
function lost() {
  if (valid && tokenFor(key))
    return `<section class="solo">${title('Room ' + code, 'Let’s reconnect.')}<p>${esc(lastError)}</p>
      ${action('retry-connection', 'Reconnect')} <a class="button alt" href="/">Back to start</a></section>`
  return `<section class="solo">${title('Room closed', 'Let’s regroup.')}<p>${esc(lastError || 'The room expired or this device doesn’t have the host key.')}</p><a class="button primary" href="/">Back to start</a></section>`
}
function badge(p) {
  const n = withHistory().findIndex((x) => x.id === p.id)
  return `<span class="badge c${n % 5}" aria-hidden="true">${esc([...p.name][0].toUpperCase())}</span>`
}
function lobby() {
  const count = state.players.length
  if (!isHost())
    return `<section class="solo">${title('Room ' + code, 'You’re in, ' + name(state.me) + '!')}
    <p>You’ll take turns judging in the order you join.</p>
    <div class="roster">${state.players.map((p) => `<span>${badge(p)} ${esc(p.name)}</span>`).join('')}</div>
    <p class="hint">${count < 3 ? 'Waiting for ' + (3 - count) + ' more to play.' : 'Waiting for the host to start.'}</p>${familyPortrait()}</section>`
  const rows = state.players
    .map((p, i) => {
      const id = p.id
      return `<li id="seat-${id}">${badge(p)}<span class="seat">${name(id)}<small>${!p.online ? 'Offline' : i === 0 ? 'First judge' : ''}</small></span>
    ${action('remove', '×', `data-id="${id}" aria-label="Remove ${name(id)}"`, 'mini')}</li>`
    })
    .join('')
  return `<section class="lobby"><div class="scan">
    <p class="eyebrow">Scan to play</p>
    ${qr ? `<a href="${joinLink}" target="_blank" rel="noopener"><img class="qr" src="${qr}" alt="Scan to join room ${code}"></a>` : ''}
    <h2 data-testid="room-code">${code}</h2>
    <p>${esc(location.host)}</p>${action('copy', 'Copy join link', '', 'link')}
  </div>
  <div class="seats">${title('Shared screen', 'Who’s in? <small>' + count + '</small>')}
  <p>Everyone playing scans with their own phone, including the host.</p>
  ${count ? `<p class="hint">Judges rotate automatically in join order.</p><ul class="order">${rows}</ul>` : familyPortrait()}
  ${action('start', count < 3 ? `Waiting for ${3 - count} more` : 'Start the game ' + buttonArrow, count < 3 || state.players.some((p) => !p.online) ? 'disabled' : '')}
  ${count >= 3 && state.players.some((p) => !p.online) ? '<p>Waiting for offline players. Remove them to start without them.</p>' : ''}</div></section>`
}
function scoreboard() {
  return `<aside class="scores"><h3>Card count <small>First to 7</small></h3><div class="roster">${all()
    .map((p) => {
      const removable =
        isHost() && p.online === false && state.players.length > 1 && state.players.includes(p)
      const remove = removable
        ? action(
            'kick',
            'Remove',
            `id="kick-${p.id}" data-id="${p.id}" aria-label="Remove ${name(p.id)}"`,
            'link kick',
          )
        : ''
      return `<span id="score-${p.id}" class="score">${badge(p)} <span>${esc(p.name)}${p.online === false ? ' <small>offline</small>' : ''}</span> <b>${p.score}</b>${remove}</span>`
    })
    .join(
      '',
    )}</div>${state.extras.length ? '<p class="hint">Absent relatives have their own piles.</p>' : ''}</aside>`
}
function roundTitle() {
  return `Round ${state.round} &nbsp; / &nbsp; ${mine() ? 'You’re the judge' : 'Judge · ' + name(state.judge)}`
}
function ready() {
  if (!mine())
    return `${title(roundTitle(), name(state.judge) + ' draws a card.')}<p class="lead">Listen up. Voting opens when the judge is ready.</p>${familyPortrait()}`
  return `${title(roundTitle(), 'Read a card aloud.')}
  <form id="openForm"><label for="prompt">Card nickname <small>Optional</small></label>
  <input id="prompt" autocomplete="off" maxlength="100" placeholder="e.g. The midnight snack" value="${esc(drafts.prompt)}">
  <p class="hint">Add a few words to remember it at the end.</p>
  <button data-testid="open" class="primary">Open voting ${buttonArrow}</button></form>${familyPortrait()}`
}
const remainingVotes = () => state.players.filter((p) => !state.voted.includes(p.id)).length
function progress() {
  const n = state.voted.length
  const total = n + remainingVotes()
  const saved = total - state.players.length
  const note = saved ? `<span class="checked">✓ ${saved} saved vote${saved === 1 ? '' : 's'}</span>` : ''
  const end = isHost() ? action('end-voting', 'End voting', '', 'primary') : ''
  return `<div class="progress"><div class="vote-status"><p role="status"><strong>${n} of ${total}</strong> votes in</p>${end}</div>
    <div class="roster">${state.players.map((p) => `<span class="${state.voted.includes(p.id) ? 'checked' : ''}">${state.voted.includes(p.id) ? '✓ ' : ''}${name(p.id)}${!p.online ? ' · offline' : ''}</span>`).join('')}${note}</div></div>`
}
function ballot() {
  if (state.mine && !editing)
    return `<p class="locked">✓ Your vote is in</p>${action('edit', 'Change my vote', '', 'link')}`
  return `<div class="picks">${all()
    .map(
      (p) =>
        `<button id="pick-${p.id}" data-action="select" data-id="${p.id}" aria-label="${name(p.id)}" aria-pressed="${p.id === selected}">${badge(p)}<span>${name(p.id)}${state.extras.includes(p) ? '<small>Not here</small>' : ''}</span></button>`,
    )
    .join('')}</div>
    ${
      adding
        ? `<form id="extraForm"><label for="extra">Who’s missing?</label>
    <div class="inline"><input id="extra" required maxlength="24" value="${esc(drafts.extra)}" placeholder="Relative’s name"><button class="alt">Add</button></div>
    ${action('cancel', 'Cancel', '', 'link')}</form>`
        : action('add', '+ Add someone who isn’t here', '', 'link')
    }
    <form id="voteForm"><label for="story">What’s the story? <small>Optional</small></label>
    <textarea id="story" maxlength="280" rows="2" placeholder="Remember the time…">${esc(drafts.story)}</textarea>
    <p class="hint">Your name will appear beside your story at the reveal.</p>
    <button data-testid="vote" class="primary" ${selected ? '' : 'disabled'}>${state.mine ? 'Update vote' : 'Lock in my vote'} ${buttonArrow}</button></form>`
}
function voting() {
  const showFamilyArt = isHost() || (!mine() && Boolean(state.mine) && !editing)
  return `${title(roundTitle(), esc(state.prompt) || 'Who gets the card?')}
    ${isHost() ? '<p class="lead">Pick a name on your phone. Keep it secret!</p>' : ballot()}
    ${progress()}
    ${mine() && state.mine && !editing ? action('reveal', remainingVotes() === 0 ? 'Reveal the votes ' + buttonArrow : 'Reveal early', '', 'primary') : ''}
    ${!isHost() && !mine() && remainingVotes() === 0 ? `<p>${name(state.judge)} can reveal the votes now.</p>` : ''}
    ${showFamilyArt ? familyPortrait() : ''}`
}
function tie() {
  const top = Math.max(...state.results.map((r) => r.count))
  const tied = state.results.filter((r) => r.count === top)
  return `${title(roundTitle(), 'It’s a tie!')}<p>${mine() ? 'Choose who gets the card.' : name(state.judge) + ' picks the winner.'}</p>
    <div class="picks">${tied.map((r) => (mine() ? action('choose', name(r.id), `data-id="${r.id}"`, 'alt') : `<strong>${name(r.id)}</strong>`)).join('')}</div>`
}
function reveal() {
  const featured = state.results.find((r) => r.stories.some((s) => s.author === state.spotlight))
  if (isHost() && featured) {
    const story = featured.stories.find((s) => s.author === state.spotlight)
    return `<div class="feature">${title('Round ' + state.round + ' · ' + (featured.id === state.winner ? 'Winner' : 'Runner-up'), name(featured.id))}
        <blockquote>“${esc(story.story)}”</blockquote><p>— ${name(story.author)}</p></div>`
  }
  function storyLine(s) {
    const active = s.author === state.spotlight
    const show = action(
      'spotlight',
      active ? 'Show all stories' : 'Show on TV',
      `data-id="${s.author}" aria-pressed="${active}"`,
      'link',
    )
    return `<blockquote>“${esc(s.story)}” <cite>— ${name(s.author)}</cite></blockquote>${mine() ? show : ''}`
  }
  const block = (r, win) => `<article class="${win ? 'winner' : 'runner'}">
    <div class="result-line">${badge(who(r.id))}<h2>${name(r.id)}</h2><strong>${r.count} vote${r.count === 1 ? '' : 's'}</strong></div>
    ${r.stories.map(storyLine).join('')}
    ${win && !r.stories.length ? '<p>Who’s got a story about this one?</p>' : ''}
    </article>`
  const rest = state.results.filter((r) => r.id !== state.winner && r.count)
  const upNext = state.nextJudge
    ? `<p class="next-judge">${state.nextJudge === state.me ? 'You’re the next judge!' : 'Next judge · ' + name(state.nextJudge)}</p>`
    : ''
  return `${title('Round ' + state.round + ' &nbsp; / &nbsp; ' + (esc(state.prompt) || 'The reveal'), 'The card goes to…')}
    ${block(
      state.results.find((r) => r.id === state.winner),
      true,
    )}
    ${rest.length ? `<h3>Runners-up</h3>${rest.map((r) => block(r, false)).join('')}` : ''}
    ${upNext}
    ${mine() ? action('done', 'Done ' + buttonArrow) : `<p class="hint">${name(state.judge)} taps Done when the stories run out.</p>`}`
}
function finished() {
  const people = withHistory().sort((a, b) => b.score - a.score)
  const winner = people.find((p) => !state.extras.includes(p) && p.score >= 7)
  return `${title('Seven cards!', name(winner?.id || state.winner) + ' wins!')}
    <p>Pass the piles around and read your cards aloud.</p>
    ${people
      .map(
        (p) =>
          `<article class="pile"><div class="result-line">${badge(p)}<h3>${esc(p.name)}</h3><strong>${p.score}</strong></div><p>${
            state.history
              .filter((h) => h.winner === p.id)
              .map((h) => esc(h.prompt) || 'Round ' + h.round)
              .join(' · ') || 'No cards this time'
          }</p></article>`,
      )
      .join('')}
    ${isHost() ? action('reset', 'Play again ' + buttonArrow) : '<p>Waiting for the host to play again.</p>'}`
}
function requests() {
  if (!isHost() || !state.requests?.length) return ''
  return state.requests
    .map(({ request, player, number }) => {
      const data = `data-id="${esc(request)}"`
      return `<section id="return-${esc(request)}" class="return-request" role="region" aria-label="Rejoin request">
      <p><strong>Let ${name(player)} back in?</strong> Match <b>${esc(number)}</b> on their phone.
      This moves their place to that phone.</p>
      <div>${action('allow-return', 'Let them in', data)}${action('deny-return', 'Decline', data, 'link')}</div></section>`
    })
    .join('')
}
function view() {
  if (!query.has('host') && !query.has('join')) return home()
  if (lastError) return lost()
  if (!state)
    return !host && (returning || !valid || !tokenFor(key))
      ? entry()
      : `<p role="status">Connecting to the room…</p>`
  const page = { lobby, ready, voting, tie, reveal, finished }[state.phase]()
  const shared = isHost() && state.phase !== 'lobby'
  const rescue = shared && !['finished', 'voting'].includes(state.phase) && who(state.judge)?.online === false
  const content =
    state.phase === 'lobby'
      ? page
      : `<section class="table ${shared ? 'shared' : ''}"><div class="round">${page}
    ${rescue ? action('pass', 'Judge offline · Pass the turn', '', 'alt') : ''}</div>
    ${state.phase !== 'finished' && (shared || state.phase === 'reveal') ? scoreboard() : ''}</section>`
  return `${!connected ? '<p role="status" class="offline">Reconnecting…</p>' : ''}${requests()}${content}`
}
function render() {
  $('invite').hidden = !host || !state || !qr
  if (host && qr) {
    $('invite-code').textContent = code
    $('invite-room').textContent = code
    if ($('invite-qr').getAttribute('src') !== qr) $('invite-qr').src = qr
  }
  $('screen').hidden = !host || !document.documentElement.requestFullscreen
  morphdom($('game'), `<main id="game">${view()}</main>`, {
    onBeforeElUpdated: (a, b) =>
      !(a.isEqualNode(b) || (a === document.activeElement && a.matches('input,textarea') && a.id === b.id)),
  })
}

function accept(next) {
  if (
    next.me === 'host' &&
    next.requests?.length &&
    next.requests[0].request !== state?.requests?.[0]?.request
  ) {
    $('invite-dialog').close()
    $('rules').close()
    window.scrollTo(0, 0)
  }
  if (next.me === 'host' && next.spotlight !== state?.spotlight) window.scrollTo(0, 0)
  if (!state || state.round !== next.round || state.phase !== next.phase) {
    selected = next.mine?.target || ''
    editing = adding = false
    pendingExtra = ''
    drafts = { story: next.mine?.story || '' }
    window.scrollTo(0, 0)
  } else if (
    next.mine &&
    (next.mine.target !== state.mine?.target || next.mine.story !== state.mine?.story)
  ) {
    editing = false
    drafts.story = next.mine.story
  }
  if (pendingExtra) {
    const match = next.extras.find((p) => p.name.toLowerCase() === pendingExtra.toLowerCase())
    if (match) {
      selected = match.id
      adding = false
      drafts.extra = pendingExtra = ''
    }
  }
  attempts = 0
  state = next
  if (selected && !all().some((p) => p.id === selected)) {
    selected = ''
    if (editing || !state.mine) error('That player left. Pick another name.')
  }
  connected = true
  delay = 750
  render()
}
function stopSocket() {
  clearTimeout(retry)
  const old = socket
  socket = null
  old?.close()
  connected = false
}
function connect(requestName = '') {
  clearTimeout(retry)
  let token = tokenFor(key)
  if (!valid || (!token && !requestName)) {
    render()
    return
  }
  connected = false
  const ws = new WebSocket(location.origin.replace(/^http/, 'ws') + '/api/rooms/' + code + '/ws')
  socket = ws
  ws.onopen = () => {
    if (socket !== ws) return ws.close()
    const hello = requestName ? { type: 'request-return', name: requestName } : { type: 'auth', token }
    ws.send(JSON.stringify({ ...hello, supportsDeparted: true }))
  }
  ws.onmessage = (event) => {
    if (socket !== ws) return
    const msg = JSON.parse(event.data)
    if (msg.type === 'waiting' && requestName && returning) {
      returning.number = msg.number
      render()
    }
    if (msg.type === 'restored' && requestName) {
      token = msg.token
      remember(key, token)
      returning = null
      requestName = ''
    }
    if (msg.type === 'error') {
      pendingExtra = ''
      error(msg.error)
    }
    if (msg.type === 'state') accept(msg)
  }
  ws.onclose = (event) => {
    if (socket !== ws) return
    connected = false
    if (requestName) {
      const reason = {
        4004: 'The host declined. Check your name or ask them to try again.',
        4005: 'A request is already waiting. Check with the host, then try again.',
        4006: 'The request timed out. Ask the host to watch the shared screen and try again.',
      }
      returning = {
        name: requestName,
        reason: reason[event.code] || 'Unable to reconnect. Check your room and try again.',
      }
    } else if (event.code === 4002) {
      lastError = 'Your game is open on another screen. Reconnect here to resume.'
    } else if (event.code === 4001 || event.code === 4003) {
      const current = tokenFor(key)
      state = null
      if (current && current !== token) {
        lastError = 'Your spot was restored in another tab. Reconnect to use it here.'
        render()
        return
      }
      remember(key, null)
      if (host) lastError = 'This room is no longer available on this screen.'
      else
        error(
          event.code === 4003
            ? 'Your place moved to another phone.'
            : 'Enter your name to rejoin, or check your room code.',
        )
    } else if (!state && ++attempts >= 5) {
      lastError =
        'We couldn’t reconnect to this room. Check your connection and reload, or ask the host for a new code.'
    } else {
      delay = Math.min(delay * 1.6, 10000)
      retry = setTimeout(connect, delay)
    }
    render()
  }
}
async function enter(path, data) {
  if (busy) return
  busy = true
  try {
    const res = await fetch('/api/rooms' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    const result = await res.json()
    if (path && res.status === 409 && result.rejoin) {
      returning = { name: result.name }
      busy = false
      render()
      return
    }
    if (!res.ok) throw new Error(result.error || 'Can’t open that room. Check your code.')
    const next = path ? 'join=' + code : 'host=' + result.code
    if (!remember('our-family-is-so-weird:' + next.replace('=', ':'), result.token)) {
      if (!path) throw new Error('Allow browser storage on this device to host a game.')
      busy = false
      connect()
      return
    }
    location.replace('/?' + next)
  } catch (e) {
    error(e.message)
    busy = false
  }
}
function send(type, data = {}) {
  if (!connected || socket?.readyState !== WebSocket.OPEN) {
    error('Reconnecting. Please try again in a moment.')
    return
  }
  socket.send(JSON.stringify({ type, round: state.round, ...data }))
}
$('game').addEventListener('input', (e) => {
  drafts[e.target.id] = e.target.value
})
$('game').addEventListener('submit', (e) => {
  e.preventDefault()
  switch (e.target.id) {
    case 'codeForm':
      location.assign('/?join=' + encodeURIComponent($('code').value.trim().toUpperCase()))
      break
    case 'joinForm':
      enter('/' + code + '/join', { name: $('name').value.trim() })
      break
    case 'openForm':
      send('open', { prompt: $('prompt').value.trim() })
      break
    case 'extraForm':
      pendingExtra = $('extra').value.trim()
      send('extra', { name: pendingExtra })
      break
    case 'voteForm': {
      if (!selected) return
      const story = $('story')
        .value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .trim()
      send('vote', { target: selected, story })
      if (state.mine?.target === selected && state.mine.story === story) {
        editing = false
        render()
      }
      break
    }
  }
})
$('game').addEventListener('click', async (e) => {
  const button = e.target.closest('[data-action]')
  if (!button) return
  const { action: a, id } = button.dataset
  switch (a) {
    case 'retry-connection':
      lastError = null
      attempts = 0
      stopSocket()
      connect()
      render()
      break
    case 'request-return':
      if (!returning || returning.waiting) break
      returning.waiting = true
      render()
      connect(returning.name)
      break
    case 'rename':
      stopSocket()
      returning = null
      render()
      $('name')?.focus()
      break
    case 'allow-return':
    case 'deny-return':
      send(a, { request: id })
      break
    case 'host':
      return enter('', {})
    case 'copy':
      return copyInvite()
    case 'kick':
      if (
        confirm(
          `Remove ${who(id).name} from play? Their cards and submitted votes stay. They’ll need your approval to return.`,
        )
      )
        send(a, { id })
      break
    case 'end-voting':
      if (!state.voted.length) {
        if (confirm('No votes yet. Skip this card without awarding it?')) send('skip-empty')
      } else if (
        !remainingVotes() ||
        confirm('Some people haven’t voted. End voting and count the votes already in?')
      ) {
        send(a)
      }
      break
    case 'remove':
      if (confirm('Remove ' + who(id).name + ' from this room?')) send(a, { id })
      break
    case 'add':
      adding = true
      render()
      $('extra').focus()
      break
    case 'cancel':
      adding = false
      render()
      break
    case 'edit':
      editing = true
      selected = all().some((p) => p.id === state.mine.target) ? state.mine.target : ''
      if (!selected) error('That player left. Pick a new name to change your vote.')
      drafts.story = state.mine.story
      render()
      break
    case 'select':
      selected = id
      render()
      break
    case 'reveal':
      if (remainingVotes() === 0 || confirm('Some people haven’t voted. Reveal without them?')) send(a)
      break
    case 'spotlight':
      send(a, { id: state.spotlight === id ? null : id })
      break
    case 'choose':
      send(a, { id })
      break
    case 'start':
    case 'done':
      send(a)
      break
    case 'pass':
      if (
        confirm(
          state.phase === 'tie'
            ? 'Ask the next player to break the tie?'
            : 'Pass the turn to the next player?',
        )
      )
        send(a)
      break
    case 'reset':
      if (confirm('Start over with the same group and clear all scores?')) send(a)
      break
  }
})
async function copyInvite() {
  try {
    await navigator.clipboard.writeText(joinLink)
    if ($('invite-dialog').open) {
      const button = $('invite-copy')
      button.textContent = 'Link copied!'
      setTimeout(() => (button.textContent = 'Copy join link'), 2000)
    } else error('Join link copied.')
  } catch {
    window.prompt('Copy this link', joinLink)
  }
}
$('invite').onclick = () => $('invite-dialog').showModal()
$('invite-copy').onclick = copyInvite
$('help').onclick = () => $('rules').showModal()
$('screen').onclick = () =>
  (document.fullscreenElement
    ? document.exitFullscreen()
    : document.documentElement.requestFullscreen()
  ).catch(() => error('Full screen isn’t available here.'))
document.addEventListener(
  'fullscreenchange',
  () => ($('screen').textContent = document.fullscreenElement ? 'Exit full screen' : 'Full screen'),
)
function resume() {
  if (!document.hidden && valid && !returning && tokenFor(key) && !lastError) {
    stopSocket()
    connect()
  }
}
document.addEventListener('visibilitychange', resume)
window.addEventListener('online', resume)
window.addEventListener('pageshow', (event) => {
  if (event.persisted) location.reload()
})
if (valid && host) {
  QRCode.toDataURL(joinLink, {
    width: 560,
    margin: 4,
    errorCorrectionLevel: 'M',
    color: { dark: '#241a3b', light: '#ffffff' },
  }).then((url) => {
    qr = url
    render()
  })
}
if (valid && tokenFor(key)) connect()
else if (host)
  lastError = 'This shared screen belongs to the device that created it. Use the join code to play.'
render()
