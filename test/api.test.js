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
