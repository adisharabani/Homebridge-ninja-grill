'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { NinjaCloud, AuthError } = require('../lib/api')

const jwt = claims => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`
const reply = (status, body) => ({ status, text: async () => JSON.stringify(body) })

function cloud(handler) {
	const calls = []
	const c = new NinjaCloud({
		email: 'someone@example.com', password: 'pw',
		fetchImpl: async (url, init) => { calls.push({ url, init }); return handler(url, init, calls) }
	})
	return { c, calls }
}
const token = () => reply(200, { id_token: jwt({ sub: 'auth0|user1', exp: Date.now() / 1000 + 3600 }) })

test('signs in once, finds the household, lists devices', async () => {
	const { c, calls } = cloud(url => {
		if (url.endsWith('/oauth/token')) return token()
		if (url.includes('/householdsEndUser')) return reply(200, { households: ['house1'] })
		return reply(200, { items: [{ deviceId: 'd1' }, null] })
	})
	assert.deepStrictEqual(await c.devices(), [{ deviceId: 'd1' }])
	assert.deepStrictEqual(await c.devices(), [{ deviceId: 'd1' }])
	assert.strictEqual(calls.filter(x => x.url.endsWith('/oauth/token')).length, 1)
	assert.strictEqual(calls.filter(x => x.url.includes('/householdsEndUser')).length, 1)
	assert.ok(calls[2].url.includes('/devicesEndUserController/house1/users/user1'))
	assert.strictEqual(calls[2].init.headers.authorization.startsWith('Bearer h.'), true)
})

test('a rejected token is renewed once', async () => {
	let rejected = false
	const { c, calls } = cloud(url => {
		if (url.endsWith('/oauth/token')) return token()
		if (url.includes('/householdsEndUser')) return reply(200, { households: ['house1'] })
		if (!rejected) { rejected = true; return reply(401, {}) }
		return reply(200, { items: [] })
	})
	assert.deepStrictEqual(await c.devices(), [])
	assert.strictEqual(calls.filter(x => x.url.endsWith('/oauth/token')).length, 2)
})

test('a refused login is an AuthError and never shows the password', async () => {
	const { c } = cloud(() => reply(403, { error: 'invalid_grant', error_description: 'Wrong email or password.' }))
	await assert.rejects(c.devices(), err => err instanceof AuthError && !err.message.includes('pw'))
})

test('errors do not carry ids from the path', async () => {
	const { c } = cloud(url => {
		if (url.endsWith('/oauth/token')) return token()
		if (url.includes('/householdsEndUser')) return reply(200, { households: ['0123456789abcdef'] })
		return reply(500, 'boom')
	})
	await assert.rejects(c.devices(), err => !err.message.includes('0123456789abcdef') && err.message.includes('500'))
})

test('stop sends the stop order to the device shadow', async () => {
	const { c, calls } = cloud(url => {
		if (url.endsWith('/oauth/token')) return token()
		if (url.includes('/householdsEndUser')) return reply(200, { households: ['house1'] })
		return reply(200, {})
	})
	await c.stopCook('d1')
	const last = calls.pop()
	assert.strictEqual(last.init.method, 'PATCH')
	assert.ok(last.url.endsWith('/devicesEndUserController/house1/devices/d1'))
	assert.deepStrictEqual(JSON.parse(last.init.body).shadow.properties.desired.Cook_Command,
		{ id: 1000, mode: 'grill', temp: 0, 'seconds set': 0, smoke: 0, 'skip preheat': 0 })
})

// ---- starting / changing a cook ----
const { cookCommand, commandMatches } = require('../lib/api')

function grillCloud({ reported, connected = true }) {
	const sent = []
	const { c } = cloud((url, init) => {
		if (url.endsWith('/oauth/token')) return token()
		if (url.includes('/householdsEndUser')) return reply(200, { households: ['house1'] })
		if (init.method === 'PATCH') {
			sent.push(JSON.parse(init.body).shadow.properties.desired.Cook_Command)
			return reply(200, {})
		}
		if (url.endsWith('/devices/d1'))
			return reply(200, { deviceId: 'd1', shadow: { properties: { reported: { Cook_Command: reported(sent) } } } })
		return reply(200, { items: [{ deviceId: 'd1', connectivityStatus: { connected } }] })
	})
	c.sleep = async () => {}
	c.ackTries = 3
	return { c, sent }
}
const settings = { mode: 'grill', seconds: 900, temp: 3 }

test('cook order in the firmware spelling, probe targets kept', () => {
	assert.deepStrictEqual(cookCommand({ mode: 'air crisp', seconds: 600, temp: 200, smoke: true, skipPreheat: true, probes: [59, null] }),
		{ mode: 'air crisp', 'seconds set': 600, temp: 200, smoke: 1, 'skip preheat': 1, probe0: { mode: 'manual', setpoint: 59 } })
})

test('an echo counts only when every sent field matches, whatever the spelling', () => {
	const sent = { id: 1001, ...cookCommand({ mode: 'air crisp', seconds: 600, temp: 200 }) }
	assert.strictEqual(commandMatches({ id: 1001, mode: 'aircrisp', secondsset: 600, temp: 200, smoke: 0, skippreheat: 0 }, sent), true)
	assert.strictEqual(commandMatches({ id: 1001, mode: 'aircrisp', secondsset: 600, temp: 180, smoke: 0, skippreheat: 0 }, sent), false)
	assert.strictEqual(commandMatches({ id: 1001 }, sent), false)
	assert.strictEqual(commandMatches(null, sent), false)
})

test('start: confirmed when the grill reports the order back, then cleared', async () => {
	const { c, sent } = grillCloud({ reported: s => s[s.length - 1] || null })
	await c.startCook('d1', settings)
	assert.strictEqual(sent[0].id, 1001)
	assert.strictEqual(sent[0].temp, 3)
	assert.strictEqual(sent[1], null)
	assert.strictEqual(sent.length, 2)
})

test('start: an unconfirmed order is taken back with a stop', async () => {
	const { c, sent } = grillCloud({ reported: () => null })
	await assert.rejects(c.startCook('d1', settings), /did not confirm/)
	assert.strictEqual(sent.length, 2)
	assert.strictEqual(sent[1].id, 1000)
})

test('change of a running cook: an unconfirmed order is taken back without stopping the cook', async () => {
	const { c, sent } = grillCloud({ reported: () => null })
	await assert.rejects(c.startCook('d1', settings, { running: true }), /did not confirm/)
	assert.deepStrictEqual(sent.slice(1), [null])
})

test('start: an order the grill had already reported before is no confirmation', async () => {
	const old = { id: 1001, ...cookCommand(settings) }
	const { c } = grillCloud({ reported: () => old })
	await assert.rejects(c.startCook('d1', settings), /did not confirm/)
})

test('start: telemetry may confirm instead', async () => {
	const { c, sent } = grillCloud({ reported: () => null })
	await c.startCook('d1', settings, { applied: () => true })
	assert.strictEqual(sent[1], null)
})

test('start: nothing is sent to an offline grill', async () => {
	const { c, sent } = grillCloud({ reported: () => null, connected: false })
	await assert.rejects(c.startCook('d1', settings), /offline/)
	assert.strictEqual(sent.filter(x => x && x.id === 1001).length, 0)
})
