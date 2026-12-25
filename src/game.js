// Pure room rules. Only viewGame's per-recipient projections are sent to browsers.
export class GameError extends Error {}
const familyCount = 16
const requireRule = (ok, msg = 'That action isn’t available right now.') => {
  if (!ok) throw new GameError(msg)
}
function clean(value, limit, optional = false) {
  requireRule(
    typeof value === 'string' && value.length <= limit,
    'Please use up to ' + limit + ' characters.',
  )
  const t = value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
  requireRule(optional || t, 'Please enter a name.')
  return t
}
const everyone = (g) => [...g.players, ...g.extras]
const isFamily = (family) => Number.isInteger(family) && family >= 1 && family <= familyCount
const joinablePhases = new Set(['lobby', 'ready', 'voting', 'tie', 'reveal', 'finished'])
const normalizeName = (name) => name.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ')
function shuffledFamilies() {
  const deck = Array.from({ length: familyCount }, (_, index) => index + 1)
  for (let index = deck.length - 1; index > 0; index--) {
    const random = new Uint32Array(1)
    crypto.getRandomValues(random)
    const swap = random[0] % (index + 1)
    ;[deck[index], deck[swap]] = [deck[swap], deck[index]]
  }
  return deck
}
function isFamilyDeck(deck, family) {
  return (
    Array.isArray(deck) &&
    deck.length < familyCount &&
    deck.every(isFamily) &&
    new Set(deck).size === deck.length &&
    !deck.includes(family)
  )
}
export function ensureFamily(g) {
  if (!isFamily(g.family)) {
    const deck = shuffledFamilies()
    g.family = deck.shift()
    g.familyDeck = deck
  } else if (!isFamilyDeck(g.familyDeck, g.family)) {
    g.familyDeck = shuffledFamilies().filter((family) => family !== g.family)
  } else return false
  return true
}
function nextFamily(g) {
  ensureFamily(g)
  if (!g.familyDeck.length) {
    g.familyDeck = shuffledFamilies()
    if (g.familyDeck[0] === g.family)
      [g.familyDeck[0], g.familyDeck[1]] = [g.familyDeck[1], g.familyDeck[0]]
  }
  g.family = g.familyDeck.shift()
}
function person(g, raw) {
  const name = clean(raw, 24)
  const normalized = normalizeName(name)
  requireRule(
    !everyone(g).some((p) => normalizeName(p.name) === normalized),
    'That name is taken. Try a nickname.',
  )
  return { id: crypto.randomUUID(), name, score: 0 }
}
export function findPlayerByName(g, raw) {
  const normalized = normalizeName(clean(raw, 24))
  return g.players.find((p) => normalizeName(p.name) === normalized)
}
export function createGame(code) {
  const game = {
    code,
    phase: 'lobby',
    round: 1,
    players: [],
    extras: [],
    judge: null,
    prompt: '',
    votes: {},
    history: [],
    winner: null,
    spotlight: null,
  }
  ensureFamily(game)
  return game
}
export function joinGame(g, name) {
  requireRule(joinablePhases.has(g.phase), 'That game is not accepting players right now.')
  requireRule(g.players.length < 24, 'This room has 24 players already.')
  const p = person(g, name)
  g.players.push(p)
  return p.id
}
function count(g) {
  const totals = new Map()
  for (const [author, { target, story }] of Object.entries(g.votes)) {
    if (!totals.has(target)) totals.set(target, { id: target, count: 0, stories: [] })
    const entry = totals.get(target)
    entry.count++
    if (story) entry.stories.push({ author, story })
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.id.localeCompare(b.id))
}
function award(g, id) {
  const p = everyone(g).find((p) => p.id === id)
  requireRule(p)
  p.score++
  g.winner = id
  g.history.push({ round: g.round, prompt: g.prompt, winner: id })
  g.phase = 'reveal'
}
const gameWon = (g) => g.players.some((p) => p.score >= 7)
function nextJudge(g, online) {
  if (gameWon(g)) return null
  const current = g.players.findIndex((p) => p.id === g.judge)
  for (let offset = 1; offset <= g.players.length; offset++) {
    const candidate = g.players[(current + offset) % g.players.length]
    if (online.has(candidate.id)) return candidate.id
  }
  return null
}
function advance(g, online) {
  const next = nextJudge(g, online)
  if (!next && !gameWon(g)) throw new GameError('Wait for a player to reconnect before passing the turn.')
  g.votes = {}
  g.spotlight = null
  if (!next) {
    g.phase = 'finished'
    return
  }
  g.judge = next
  g.round++
  g.prompt = ''
  g.winner = null
  nextFamily(g)
  g.phase = 'ready'
}
export function play(g, actor, msg, online) {
  const host = actor === 'host'
  const player = g.players.some((p) => p.id === actor)
  const judge = player && actor === g.judge
  requireRule(host || player)
  requireRule(msg.round === g.round, 'The round has changed.')
  const phase = g.phase
  switch (msg.type) {
    case 'remove':
      requireRule(host && phase === 'lobby' && g.players.some((p) => p.id === msg.id))
      g.players = g.players.filter((p) => p.id !== msg.id)
      break
    case 'start': {
      requireRule(host && phase === 'lobby')
      requireRule(g.players.length >= 3, 'You need at least three players.')
      requireRule(
        g.players.every((p) => online.has(p.id)),
        'Wait for everyone to connect or remove offline players.',
      )
      g.judge = g.players[0].id
      nextFamily(g)
      g.phase = 'ready'
      break
    }
    case 'open':
      requireRule(judge && phase === 'ready')
      g.prompt = clean(msg.prompt ?? '', 100, true)
      g.phase = 'voting'
      break
    case 'extra':
      requireRule(player && phase === 'voting')
      requireRule(g.extras.length < 24, 'All 24 extra seats are taken.')
      g.extras.push(person(g, msg.name))
      break
    case 'vote':
      requireRule(player && phase === 'voting' && everyone(g).some((p) => p.id === msg.target))
      g.votes[actor] = { target: msg.target, story: clean(msg.story ?? '', 280, true) }
      break
    case 'reveal': {
      requireRule(judge && phase === 'voting' && g.votes[actor])
      const results = count(g)
      if (results[0].count === results[1]?.count) g.phase = 'tie'
      else award(g, results[0].id)
      break
    }
    case 'choose': {
      requireRule(phase === 'tie' && judge)
      const results = count(g)
      requireRule(results.some((r) => r.id === msg.id && r.count === results[0].count))
      award(g, msg.id)
      break
    }
    case 'spotlight':
      requireRule(
        phase === 'reveal' &&
          judge &&
          (msg.id === null ||
            (typeof msg.id === 'string' && Object.hasOwn(g.votes, msg.id) && g.votes[msg.id].story)),
      )
      g.spotlight = msg.id
      break
    case 'done':
      requireRule(judge && phase === 'reveal')
      advance(g, online)
      break
    case 'pass':
      requireRule(
        host && phase !== 'lobby' && phase !== 'finished' && !online.has(g.judge),
        'The judge is still connected.',
      )
      advance(g, online)
      break
    case 'reset':
      requireRule(host && phase === 'finished')
      ensureFamily(g)
      Object.assign(g, createGame(g.code), {
        players: g.players.map((p) => ({ ...p, score: 0 })),
        family: g.family,
        familyDeck: g.familyDeck,
      })
      nextFamily(g)
      break
    default:
      throw new GameError('Unknown action.')
  }
}
export function viewGame(g, me, online) {
  requireRule(me === 'host' || g.players.some((p) => p.id === me))
  const { code, phase, round, players, extras, judge, prompt, winner, history, spotlight, family } = g
  const results =
    phase === 'reveal'
      ? count(g)
      : phase === 'tie'
        ? count(g).map(({ id, count }) => ({ id, count, stories: [] }))
        : []
  return {
    type: 'state',
    code,
    family,
    phase,
    round,
    me,
    players: players.map((p) => ({ ...p, online: online.has(p.id) })),
    extras,
    judge,
    nextJudge: phase === 'reveal' ? nextJudge(g, online) : null,
    prompt,
    voted: Object.keys(g.votes),
    mine: g.votes[me] ?? null,
    results,
    winner,
    history: phase === 'finished' ? history : [],
    spotlight,
  }
}
