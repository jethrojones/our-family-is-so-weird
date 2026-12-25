import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  GameError,
  createGame,
  ensureFamily,
  findPlayerByName,
  joinGame,
  play,
  restorePlayer,
  viewGame,
} from '../src/game.js'

const names = ['Ava', 'Ben', 'Cat', 'Drew', 'Eli']

function room(count = 3) {
  const game = createGame('ABC234')
  const ids = names.slice(0, count).map((name) => joinGame(game, name))
  const online = new Set(ids)
  return { game, ids, online }
}

function message(game, type, fields = {}) {
  return { type, round: game.round, ...fields }
}

function act(game, actor, type, fields = {}, online) {
  return play(game, actor, message(game, type, fields), online)
}

function start(game, ids, online) {
  act(game, 'host', 'start', {}, online)
  assert.equal(game.judge, ids[0])
  assert.equal(game.phase, 'ready')
  assert.equal(game.round, 1)
}

function open(game, judge, prompt = 'The family card', online) {
  act(game, judge, 'open', { prompt }, online)
  assert.equal(game.phase, 'voting')
}

function voteAll(game, ids, target, online, story = (id) => `story-${id}`) {
  for (const id of ids) act(game, id, 'vote', { target, story: story(id) }, online)
}

function assertPublicShape(state, game, online) {
  assert.ok(Number.isInteger(state.family) && state.family >= 1 && state.family <= 16)
  assert.equal(state.family, game.family)
  assert.equal(Object.hasOwn(state, 'familyDeck'), false)
  assert.equal(state.phase, game.phase)
  assert.equal(state.round, game.round)
  assert.equal(state.judge, game.judge)
  assert.equal(state.winner, game.winner)
  assert.deepEqual(
    state.players,
    game.players.map((player) => ({
      id: player.id,
      name: player.name,
      score: player.score,
      online: online.has(player.id),
    })),
  )
  assert.deepEqual(
    state.extras,
    game.extras.map((player) => ({
      id: player.id,
      name: player.name,
      score: player.score,
      online: false,
    })),
  )
  assert.deepEqual(state.departed, game.departed ?? [])
  assert.ok(Array.isArray(state.voted))
  assert.ok(Array.isArray(state.results))
  assert.ok(!Object.hasOwn(state, 'votes'))
}

function family(game, me, online) {
  return viewGame(game, me, online).family
}

test('finds normalized active players, including offline players but not extras', () => {
  const { game, ids, online } = room()

  assert.equal(findPlayerByName(game, '  aVa  '), game.players[0])
  assert.equal(findPlayerByName(game, 'BEN'), game.players[1])
  assert.equal(findPlayerByName(game, 'Nobody'), undefined)

  start(game, ids, online)
  online.delete(ids[1])
  open(game, ids[0], 'Name lookup', online)
  act(game, ids[0], 'extra', { name: 'Uncle Lou' }, online)
  assert.equal(findPlayerByName(game, 'uncle   lou'), undefined)

  assert.throws(() => findPlayerByName(game, null), GameError)
  assert.throws(() => findPlayerByName(game, 'x'.repeat(25)), GameError)
})

test('allows late players in every active phase without changing the round state', () => {
  const { game, ids, online } = room()
  start(game, ids, online)

  const readyId = joinGame(game, 'Fay')
  online.add(readyId)
  assert.deepEqual(game.players.map((player) => player.id), [...ids, readyId])
  assert.equal(game.judge, ids[0])
  assert.equal(game.round, 1)

  open(game, ids[0], 'Late join card', online)
  act(game, ids[0], 'vote', { target: ids[1], story: 'old-story-0' }, online)
  act(game, ids[1], 'vote', { target: ids[2], story: 'old-story-1' }, online)
  act(game, ids[2], 'vote', { target: ids[1], story: 'old-story-2' }, online)

  const votingId = joinGame(game, 'Gus')
  online.add(votingId)
  assert.equal(game.judge, ids[0])
  assert.equal(game.round, 1)
  assert.deepEqual(game.votes[ids[0]], { target: ids[1], story: 'old-story-0' })
  assert.deepEqual(game.votes[ids[1]], { target: ids[2], story: 'old-story-1' })
  assert.deepEqual(game.votes[ids[2]], { target: ids[1], story: 'old-story-2' })

  act(game, votingId, 'vote', { target: ids[2], story: 'late-story' }, online)
  const votingView = viewGame(game, votingId, online)
  assert.deepEqual(votingView.mine, { target: ids[2], story: 'late-story' })
  assert.deepEqual(votingView.voted, [ids[0], ids[1], ids[2], votingId])
  assert.equal(JSON.stringify(votingView).includes('old-story-0'), false)

  act(game, ids[0], 'reveal', {}, online)
  assert.equal(game.phase, 'tie')
  const votesBeforeTieJoin = structuredClone(game.votes)
  const tieId = joinGame(game, 'Hank')
  online.add(tieId)
  assert.deepEqual(game.votes, votesBeforeTieJoin)
  assert.equal(game.judge, ids[0])
  assert.equal(game.round, 1)
  assert.equal(viewGame(game, tieId, online).mine, null)
  assert.ok(viewGame(game, tieId, online).results.every((result) => result.stories.length === 0))

  act(game, ids[0], 'choose', { id: ids[1] }, online)
  assert.equal(game.phase, 'reveal')
  const winnerBeforeRevealJoin = game.winner
  const scoresBeforeRevealJoin = game.players.map((player) => player.score)
  const historyBeforeRevealJoin = structuredClone(game.history)
  const revealId = joinGame(game, 'Ivy')
  online.add(revealId)

  assert.equal(game.winner, winnerBeforeRevealJoin)
  assert.deepEqual(
    game.players.map((player) => player.score),
    [...scoresBeforeRevealJoin, 0],
  )
  assert.deepEqual(game.history, historyBeforeRevealJoin)
  assert.deepEqual(game.players.map((player) => player.id), [...ids, readyId, votingId, tieId, revealId])
  assert.deepEqual(viewGame(game, revealId, online).voted, Object.keys(votesBeforeTieJoin))
  assert.equal(viewGame(game, revealId, online).mine, null)

  act(game, ids[0], 'done', {}, online)
  assert.equal(game.phase, 'ready')
  assert.equal(game.round, 2)
  assert.equal(game.judge, ids[1])
})

test('keeps duplicate-name and player-cap protection for late joins', () => {
  const { game, ids, online } = room()
  start(game, ids, online)
  open(game, ids[0], 'Duplicate name card', online)
  act(game, ids[0], 'extra', { name: 'Uncle Lou' }, online)

  assert.throws(() => joinGame(game, 'uncle  lou'), GameError)
  for (let index = game.players.length; index < 24; index++) joinGame(game, `Player ${index}`)
  assert.equal(game.players.length, 24)
  assert.throws(() => joinGame(game, 'One Too Many'), GameError)
})

test('starts a room in a lobby and exposes the public state shape', () => {
  const { game, online } = room(0)

  assert.equal(game.phase, 'lobby')
  assert.equal(game.round, 1)
  const state = viewGame(game, 'host', online)

  assertPublicShape(state, game, online)
  assert.deepEqual(state.players, [])
  assert.deepEqual(state.extras, [])
  assert.equal(state.mine, null)
  assert.deepEqual(state.voted, [])
  assert.deepEqual(state.results, [])
})

test('shares a nonrepeating family illustration deck across viewers and reconnects', () => {
  const { game, ids, online } = room()
  const seen = [family(game, 'host', online)]

  assert.equal(seen[0], family(game, ids[1], online))
  start(game, ids, online)
  seen.push(family(game, ids[0], online))
  assert.notEqual(seen[1], seen[0])

  const withoutBen = new Set(online)
  withoutBen.delete(ids[1])
  assert.equal(family(game, 'host', withoutBen), family(game, ids[1], online))

  for (let round = 1; round <= 14; round++) {
    const judge = game.judge
    open(game, judge, `Card ${round}`, online)
    voteAll(game, ids, ids[(round - 1) % ids.length], online)
    act(game, judge, 'reveal', {}, online)
    act(game, judge, 'done', {}, online)
    seen.push(family(game, ids[round % ids.length], online))
  }

  assert.equal(new Set(seen).size, 16)
  const previous = seen.at(-1)
  const judge = game.judge
  open(game, judge, 'Card 15', online)
  voteAll(game, ids, ids[2], online)
  act(game, judge, 'reveal', {}, online)
  act(game, judge, 'done', {}, online)
  assert.notEqual(family(game, 'host', online), previous)
})

test('hydrates one stable family illustration for legacy rooms', () => {
  const { game, ids, online } = room()
  delete game.family
  delete game.familyDeck

  assert.equal(ensureFamily(game), true)
  const first = viewGame(game, 'host', online)
  const reloaded = structuredClone(game)
  assert.equal(ensureFamily(reloaded), false)
  assert.deepEqual(reloaded.familyDeck, game.familyDeck)
  const again = viewGame(reloaded, 'host', online)
  const player = viewGame(reloaded, ids[0], online)

  assert.ok(Number.isInteger(first.family) && first.family >= 1 && first.family <= 16)
  assert.equal(again.family, first.family)
  assert.equal(player.family, first.family)
  assert.equal(Object.hasOwn(first, 'familyDeck'), false)
  assert.ok(Array.isArray(game.familyDeck))
})

test('keeps votes private, rejects non-judges, and rejects stale rounds', () => {
  const { game, ids, online } = room()
  start(game, ids, online)

  assert.throws(
    () => play(game, ids[1], message(game, 'open', { prompt: 'Not your turn' }), online),
    GameError,
  )
  assert.throws(
    () => play(game, ids[0], { type: 'open', round: game.round - 1, prompt: 'Old card' }, online),
    GameError,
  )

  open(game, ids[0], 'The midnight snack', online)
  act(game, ids[0], 'vote', { target: ids[1], story: 'Ava saw it' }, online)

  const benView = viewGame(game, ids[1], online)
  assertPublicShape(benView, game, online)
  assert.deepEqual(benView.voted, [ids[0]])
  assert.equal(benView.mine, null)
  assert.deepEqual(benView.results, [])
  assert.equal(JSON.stringify(benView).includes('Ava saw it'), false)
  assert.equal(Object.hasOwn(benView, 'votes'), false)

  assert.throws(
    () => play(game, ids[1], { type: 'vote', round: game.round - 1, target: ids[2], story: '' }, online),
    GameError,
  )
  act(game, ids[1], 'vote', { target: ids[1], story: 'Ben saw it' }, online)
  act(game, ids[2], 'vote', { target: ids[1], story: 'Cat saw it' }, online)

  const judgeView = viewGame(game, ids[0], online)
  assertPublicShape(judgeView, game, online)
  assert.deepEqual(judgeView.voted, ids)
  assert.deepEqual(judgeView.mine, { target: ids[1], story: 'Ava saw it' })
  assert.deepEqual(judgeView.results, [])
  assert.equal(JSON.stringify(judgeView).includes('Ben saw it'), false)

  assert.throws(() => act(game, ids[1], 'reveal', {}, online), GameError)
  act(game, ids[0], 'reveal', {}, online)
  assert.equal(game.phase, 'reveal')

  const revealed = viewGame(game, ids[1], online)
  assertPublicShape(revealed, game, online)
  assert.equal(revealed.results.find((result) => result.id === ids[1]).count, 3)
  assert.deepEqual(revealed.results.find((result) => result.id === ids[1]).stories, [
    { story: 'Ava saw it', author: ids[0] },
    { story: 'Ben saw it', author: ids[1] },
    { story: 'Cat saw it', author: ids[2] },
  ])
})

test('requires the judge to break a tie and hides stories until the tie is resolved', () => {
  const { game, ids, online } = room(5)
  start(game, ids, online)
  open(game, ids[0], 'Tie card', online)

  const targets = [ids[1], ids[2], ids[1], ids[2], ids[3]]
  for (const [index, id] of ids.entries()) {
    act(game, id, 'vote', { target: targets[index], story: `tie-story-${index}` }, online)
  }
  act(game, ids[0], 'reveal', {}, online)

  assert.equal(game.phase, 'tie')
  const tieView = viewGame(game, ids[0], online)
  assertPublicShape(tieView, game, online)
  assert.deepEqual(
    tieView.results.map(({ id, count }) => ({ id, count })).sort((a, b) => a.id.localeCompare(b.id)),
    [
      { id: ids[1], count: 2 },
      { id: ids[2], count: 2 },
      { id: ids[3], count: 1 },
    ].sort((a, b) => a.id.localeCompare(b.id)),
  )
  assert.ok(tieView.results.every((result) => result.stories.length === 0))
  assert.equal(JSON.stringify(tieView).includes('tie-story-0'), true)
  for (let index = 1; index < ids.length; index++) {
    assert.equal(JSON.stringify(tieView).includes(`tie-story-${index}`), false)
  }

  assert.throws(() => act(game, ids[0], 'choose', { id: ids[3] }, online), GameError)
  assert.throws(() => act(game, ids[1], 'choose', { id: ids[1] }, online), GameError)
  act(game, ids[0], 'choose', { id: ids[1] }, online)
  assert.equal(game.phase, 'reveal')
  assert.equal(game.winner, ids[1])
  assert.equal(
    viewGame(game, ids[0], online).results.find((result) => result.id === ids[1]).stories.length,
    2,
  )

  act(game, ids[0], 'done', {}, online)
  assert.equal(game.phase, 'ready')
  assert.equal(game.players.find((player) => player.id === ids[1]).score, 1)
})

test('keeps an absent relative in a separate pile and supports reveal spotlight', () => {
  const { game, ids, online } = room()
  start(game, ids, online)
  open(game, ids[0], 'The missing relative', online)
  act(game, ids[0], 'extra', { name: 'Uncle Lou' }, online)

  assert.equal(game.extras.length, 1)
  const extra = game.extras[0]
  assert.equal(typeof extra.id, 'string')
  assert.equal(extra.name, 'Uncle Lou')
  assert.equal(extra.score, 0)

  voteAll(game, ids, extra.id, online, (id) => `story-${id}`)
  act(game, ids[0], 'reveal', {}, online)
  assert.equal(game.phase, 'reveal')
  assert.equal(game.winner, extra.id)

  act(game, ids[0], 'spotlight', { id: ids[1] }, online)
  assert.equal(game.spotlight, ids[1])
  const spotlight = viewGame(game, ids[0], online)
  assert.equal(spotlight.spotlight, ids[1])
  assert.ok(
    spotlight.results
      .find((result) => result.id === extra.id)
      .stories.some((story) => story.author === ids[1]),
  )

  assert.throws(() => act(game, ids[1], 'spotlight', { id: ids[2] }, online), GameError)
  assert.throws(() => act(game, ids[0], 'spotlight', { id: extra.id }, online), GameError)
  act(game, ids[0], 'done', {}, online)
  assert.equal(
    game.players.every((player) => player.score === 0),
    true,
  )
  assert.equal(game.extras[0].score, 1)
})

test('finishes when a player reaches seven cards and resets to a fresh lobby', () => {
  const { game, ids, online } = room()
  const winner = ids[1]
  start(game, ids, online)

  for (let card = 1; card <= 7; card++) {
    const judge = game.judge
    open(game, judge, `Card ${card}`, online)
    voteAll(game, ids, winner, online, (id) => `round-${card}-${id}`)
    act(game, judge, 'reveal', {}, online)
    assert.equal(game.winner, winner)
    assert.equal(viewGame(game, 'host', online).nextJudge, card === 7 ? null : ids[card % ids.length])
    act(game, judge, 'done', {}, online)

    assert.equal(game.players.find((player) => player.id === winner).score, card)
    if (card < 7) {
      assert.equal(game.phase, 'ready')
      assert.equal(game.round, card + 1)
      assert.equal(game.judge, ids[card % ids.length])
    }
  }

  assert.equal(game.phase, 'finished')
  assert.equal(game.round, 7)
  assert.equal(game.winner, winner)
  assert.equal(game.players.find((player) => player.id === winner).score, 7)

  const scoresBeforeReplayJoin = game.players.map((player) => player.score)
  const replayId = joinGame(game, 'Fay')
  online.add(replayId)
  assert.equal(game.phase, 'finished')
  assert.equal(game.round, 7)
  assert.equal(game.winner, winner)
  assert.deepEqual(
    game.players.slice(0, ids.length).map((player) => player.score),
    scoresBeforeReplayJoin,
  )
  assert.equal(game.players.at(-1).id, replayId)
  assert.equal(game.players.at(-1).score, 0)

  const finished = viewGame(game, 'host', online)
  assertPublicShape(finished, game, online)
  assert.equal(finished.players.find((player) => player.id === winner).score, 7)

  const familyBeforeReset = finished.family
  const remainingFamilyDeck = [...game.familyDeck]

  act(game, 'host', 'reset', {}, online)
  assert.equal(game.phase, 'lobby')
  assert.equal(game.round, 1)
  assert.equal(game.winner, null)
  assert.equal(game.players.length, 4)
  assert.ok(game.players.every((player) => player.score === 0))
  assert.deepEqual(game.extras, [])
  assert.deepEqual(viewGame(game, 'host', online).voted, [])
  assert.equal(family(game, 'host', online), remainingFamilyDeck[0])
  assert.notEqual(game.family, familyBeforeReset)
  assert.deepEqual(game.familyDeck, remainingFamilyDeck.slice(1))

  start(game, ids, online)
  assert.equal(family(game, 'host', online), remainingFamilyDeck[1])
})

test('only the host can start with three connected players and join order is authoritative', () => {
  const { game, ids, online } = room(2)
  assert.throws(() => act(game, 'host', 'start', {}, online), GameError)
  const third = joinGame(game, 'Cat')
  assert.throws(() => act(game, 'host', 'start', {}, online), GameError)
  online.add(third)
  assert.throws(() => act(game, third, 'start', {}, online), GameError)
  act(game, 'host', 'start', { order: [third, ids[1], ids[0]] }, online)
  assert.equal(game.judge, ids[0])
  assert.equal(viewGame(game, third, online).nextJudge, null)
})

test('rotation skips offline players, preserves their place, and handles an empty room', () => {
  const { game, ids, online } = room()
  const [first, second, third] = ids
  start(game, ids, online)
  open(game, first, 'Family lore', online)
  voteAll(game, ids, third, online)
  act(game, first, 'reveal', {}, online)
  online.delete(second)
  assert.equal(viewGame(game, first, online).nextJudge, third)
  act(game, first, 'done', {}, online)
  assert.equal(game.judge, third)
  online.clear()
  assert.throws(() => act(game, 'host', 'pass', {}, online), GameError)
  assert.equal(game.judge, third)
  online.add(second)
  act(game, 'host', 'pass', {}, online)
  assert.equal(game.judge, second)
})

test('lets the host end saved voting and gives an offline tied round to a present judge', () => {
  const { game, ids, online } = room(4)
  start(game, ids, online)
  open(game, ids[0], 'Host ends voting', online)

  act(game, ids[1], 'vote', { target: ids[2], story: 'Only Ben voted' }, online)
  assert.throws(() => act(game, ids[0], 'reveal', {}, online), GameError)
  assert.throws(() => act(game, ids[1], 'end-voting', {}, online), GameError)

  act(game, 'host', 'end-voting', {}, online)
  assert.equal(game.phase, 'reveal')
  assert.equal(game.winner, ids[2])
  assert.equal(game.players.find((player) => player.id === ids[2]).score, 1)

  act(game, ids[0], 'done', {}, online)
  assert.equal(game.judge, ids[1])
  assert.equal(game.round, 2)

  open(game, ids[1], 'Offline judge tie', online)
  online.delete(ids[1])
  act(game, ids[2], 'vote', { target: ids[2], story: 'Cat picks Cat' }, online)
  act(game, ids[3], 'vote', { target: ids[3], story: 'Drew picks Drew' }, online)

  act(game, 'host', 'end-voting', {}, online)
  assert.equal(game.phase, 'tie')
  assert.equal(game.judge, ids[2])
  assert.deepEqual(viewGame(game, 'host', online).voted, [ids[2], ids[3]])

  act(game, ids[2], 'choose', { id: ids[2] }, online)
  assert.equal(game.phase, 'reveal')
  assert.equal(game.winner, ids[2])
})

test('skips only an empty voting round and never lets pass clear voting ballots', () => {
  const { game, ids, online } = room()
  start(game, ids, online)
  open(game, ids[0], 'Nobody has voted', online)

  assert.throws(() => act(game, ids[1], 'skip-empty', {}, online), GameError)
  assert.throws(() => act(game, 'host', 'end-voting', {}, online), GameError)
  act(game, 'host', 'skip-empty', {}, online)
  assert.equal(game.phase, 'ready')
  assert.equal(game.round, 2)
  assert.equal(game.judge, ids[1])
  assert.deepEqual(game.history, [])
  assert.deepEqual(game.votes, {})

  open(game, ids[1], 'A saved ballot stays saved', online)
  act(game, ids[1], 'vote', { target: ids[2], story: 'Do not lose this' }, online)
  online.delete(ids[1])
  const savedVotes = structuredClone(game.votes)

  assert.throws(() => act(game, 'host', 'skip-empty', {}, online), GameError)
  assert.throws(() => act(game, 'host', 'pass', {}, online), GameError)
  assert.equal(game.phase, 'voting')
  assert.deepEqual(game.votes, savedVotes)
  assert.deepEqual(viewGame(game, 'host', online).voted, [ids[1]])
})

test('archives disconnected players without changing ballots and can award a departed seventh card', () => {
  const { game, ids, online } = room(4)
  start(game, ids, online)
  open(game, ids[0], 'The departed player can still win', online)
  game.players.find((player) => player.id === ids[1]).score = 6
  act(game, ids[0], 'vote', { target: ids[1], story: 'Ava voted for Ben' }, online)
  act(game, ids[1], 'vote', { target: ids[1], story: 'Ben voted for Ben' }, online)
  act(game, ids[2], 'vote', { target: ids[1], story: 'Cat voted for Ben' }, online)

  assert.throws(() => act(game, 'host', 'kick', { id: ids[2] }, online), GameError)
  online.delete(ids[1])
  act(game, 'host', 'kick', { id: ids[1] }, online)

  const departed = game.departed[0]
  assert.deepEqual(
    game.players.map((player) => player.id),
    [ids[0], ids[2], ids[3]],
  )
  assert.equal(departed.id, ids[1])
  assert.equal(departed.score, 6)
  assert.equal(findPlayerByName(game, ' ben '), departed)
  assert.throws(() => joinGame(game, 'BEN'), GameError)
  assert.deepEqual(viewGame(game, 'host', online).departed, [departed])
  assert.deepEqual(viewGame(game, 'host', online).voted, [ids[0], ids[1], ids[2]])

  assert.throws(
    () => act(game, ids[3], 'vote', { target: ids[1], story: 'Too late to target Ben' }, online),
    GameError,
  )
  act(game, ids[3], 'vote', { target: ids[2], story: 'Drew voted for Cat' }, online)
  act(game, 'host', 'end-voting', {}, online)

  assert.equal(game.phase, 'reveal')
  assert.equal(game.winner, ids[1])
  assert.equal(departed.score, 7)
  assert.deepEqual(game.history, [{ round: 1, prompt: 'The departed player can still win', winner: ids[1] }])
  const result = viewGame(game, 'host', online).results.find((entry) => entry.id === ids[1])
  assert.equal(result.count, 3)
  assert.ok(result.stories.some((story) => story.author === ids[1]))

  act(game, ids[0], 'done', {}, online)
  assert.equal(game.phase, 'finished')
})

test('keeps the round when replacing an offline judge and passes ties without clearing ballots', () => {
  const { game, ids, online } = room(4)
  start(game, ids, online)
  online.delete(ids[0])
  act(game, 'host', 'kick', { id: ids[0] }, online)

  assert.equal(game.phase, 'ready')
  assert.equal(game.round, 1)
  assert.equal(game.judge, ids[1])
  assert.deepEqual(
    game.players.map((player) => player.id),
    ids.slice(1),
  )

  open(game, ids[1], 'Pass this tied vote', online)
  act(game, ids[1], 'vote', { target: ids[1], story: 'Ben vote' }, online)
  act(game, ids[2], 'vote', { target: ids[2], story: 'Cat vote' }, online)
  act(game, ids[1], 'reveal', {}, online)
  assert.equal(game.phase, 'tie')
  const tiedVotes = structuredClone(game.votes)

  online.delete(ids[1])
  act(game, 'host', 'pass', {}, online)
  assert.equal(game.phase, 'tie')
  assert.equal(game.round, 1)
  assert.equal(game.judge, ids[2])
  assert.deepEqual(game.votes, tiedVotes)
  assert.deepEqual(viewGame(game, 'host', online).voted, [ids[1], ids[2]])

  act(game, ids[2], 'choose', { id: ids[1] }, online)
  assert.equal(game.phase, 'reveal')

  const fallback = room()
  start(fallback.game, fallback.ids, fallback.online)
  fallback.online.clear()
  act(fallback.game, 'host', 'kick', { id: fallback.ids[0] }, fallback.online)
  assert.equal(fallback.game.judge, fallback.ids[1])
  assert.equal(fallback.game.phase, 'ready')
  assert.equal(fallback.game.round, 1)
})

test('restores a departed player at the roster end and clears departures on reset', () => {
  const { game, ids, online } = room()
  start(game, ids, online)
  open(game, ids[0], 'A returning player keeps their ballot', online)
  game.players.find((player) => player.id === ids[1]).score = 3
  act(game, ids[1], 'vote', { target: ids[2], story: 'Ben ballot' }, online)
  online.delete(ids[1])
  act(game, 'host', 'kick', { id: ids[1] }, online)
  const ballot = structuredClone(game.votes[ids[1]])

  assert.throws(() => joinGame(game, 'ben'), GameError)
  assert.equal(restorePlayer(game, ids[1]), ids[1])
  assert.deepEqual(
    game.players.map((player) => player.id),
    [ids[0], ids[2], ids[1]],
  )
  assert.equal(game.players.at(-1).score, 3)
  assert.deepEqual(game.departed, [])
  assert.deepEqual(game.votes[ids[1]], ballot)
  assert.equal(findPlayerByName(game, 'BEN'), game.players.at(-1))

  const capped = room()
  start(capped.game, capped.ids, capped.online)
  capped.online.delete(capped.ids[1])
  act(capped.game, 'host', 'kick', { id: capped.ids[1] }, capped.online)
  for (let index = capped.game.players.length; index < 24; index++) joinGame(capped.game, `Capacity ${index}`)
  assert.throws(() => restorePlayer(capped.game, capped.ids[1]), GameError)

  const resettable = room()
  start(resettable.game, resettable.ids, resettable.online)
  resettable.online.delete(resettable.ids[1])
  act(resettable.game, 'host', 'kick', { id: resettable.ids[1] }, resettable.online)
  resettable.game.phase = 'finished'
  act(resettable.game, 'host', 'reset', {}, resettable.online)
  assert.deepEqual(resettable.game.departed, [])
  assert.deepEqual(viewGame(resettable.game, 'host', resettable.online).departed, [])
  assert.equal(findPlayerByName(resettable.game, 'Ben'), undefined)
})
