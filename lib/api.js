'use strict'
// SharkNinja cloud client for connected Ninja grills.
// Login is the Ninja app's own Auth0 password login; the grill is then read from
// (and stopped through) SharkNinja's AWS backend. No dependencies: Node's fetch.
// The protocol was worked out by https://github.com/coxtor/ninja-woodfire-integration (MIT).

// Identifiers the official Ninja Kitchen app itself sends; they are the same in
// every install of the app and are not account secrets.
const REGIONS = {
	EU: {
		authBase: 'https://logineu.sharkninja.com',
		audience: 'https://sharkninja-eu-prod.eu.auth0.com/api/v2/',
		clientId: 'WjsyFHxF1B1OT7EEh0LWc3NZJktQ2an2',
		apiBase: 'https://stakra.rannsaka.thor.skegox.com',
		apiKey: 'T5m8d45crZDV9I5aCEZr4n2gSqJW64r2RNXqqhh1'
	},
	NA: {
		authBase: 'https://login.sharkninja.com',
		audience: 'https://sharkninja-prod.us.auth0.com/api/v2/',
		clientId: 'Jz8oxd4LMwOD7wFbGoR0ji43o292SB0s',
		apiBase: 'https://stakra.slatra.thor.skegox.com',
		apiKey: 'QQdbSrgicK2PxvACI1a2P5AN2xgO78Lw1VvnYczb'
	}
}

const USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 ' +
	'(KHTML, like Gecko) Chrome/139.0.0.0 Mobile Safari/537.36'
const TIMEOUT_MS = 20000

class AuthError extends Error {}

function jwtClaims(token) {
	try {
		return JSON.parse(Buffer.from(String(token).split('.')[1], 'base64url').toString('utf8')) || {}
	} catch (err) {
		return {}
	}
}

class NinjaCloud {
	constructor({ email, password, region = 'EU', fetchImpl } = {}) {
		this.email = email
		this.password = password
		this.region = REGIONS[String(region).toUpperCase()] || REGIONS.EU
		this.fetch = fetchImpl || globalThis.fetch
		this.token = null
		this.userId = ''
		this.expiresAt = 0
		this.household = null
		this.loggingIn = null
	}

	async request(method, url, { headers, body } = {}) {
		let res, text
		try {
			res = await this.fetch(url, {
				method,
				headers,
				body: body === undefined ? undefined : JSON.stringify(body),
				signal: AbortSignal.timeout(TIMEOUT_MS)
			})
			text = await res.text()
		} catch (err) {
			throw new Error(`${method} ${new URL(url).pathname}: ${err.message || err}`)
		}
		let data = text
		try { data = JSON.parse(text) } catch (err) { /* keep the text */ }
		return { status: res.status, data }
	}

	// One login at a time, however many callers are waiting for it.
	login() {
		if (!this.loggingIn)
			this.loggingIn = this._login().finally(() => { this.loggingIn = null })
		return this.loggingIn
	}

	async _login() {
		const { status, data } = await this.request('POST', `${this.region.authBase}/oauth/token`, {
			headers: { 'content-type': 'application/json', 'user-agent': USER_AGENT },
			body: {
				grant_type: 'http://auth0.com/oauth/grant-type/password-realm',
				username: this.email,
				password: this.password,
				audience: this.region.audience,
				scope: 'openid profile email read:current_user offline_access',
				client_id: this.region.clientId,
				realm: 'Username-Password-Authentication'
			}
		})
		if (status !== 200 || !data || !data.id_token) {
			const why = (data && (data.error_description || data.error)) || String(data).slice(0, 200)
			if (status === 401 || status === 403)
				throw new AuthError(`SharkNinja login refused (${status}): ${why}`)
			throw new Error(`SharkNinja login failed (${status}): ${why}`)
		}
		const claims = jwtClaims(data.id_token)
		const exp = typeof claims.exp === 'number' ? claims.exp : Date.now() / 1000 + (Number(data.expires_in) || 3600)
		this.token = data.id_token
		this.userId = String(claims.sub || '').replace(/^auth0\|/, '')
		this.expiresAt = (exp - 60) * 1000
		if (!this.userId)
			throw new Error('SharkNinja login gave no user id')
	}

	async api(method, path, body) {
		for (let attempt = 0; ; attempt++) {
			if (!this.token || Date.now() >= this.expiresAt)
				await this.login()
			const { status, data } = await this.request(method, this.region.apiBase + path, {
				headers: {
					authorization: `Bearer ${this.token}`,
					'x-api-key': this.region.apiKey,
					'x-iotn-caller': 'ENDUSER_MOBILEAPP',
					'x-sn-nonce': '12345',
					'x-sn-date': new Date().toISOString(),
					'content-type': 'application/json'
				},
				body
			})
			if (status === 200 || status === 201)
				return data
			if (status === 401 && attempt === 0) {
				this.token = null
				continue
			}
			const err = new Error(`${method} ${path.split('?')[0].replace(/\/[^/]{12,}/g, '/…')} answered ${status}`)
			err.status = status
			throw err
		}
	}

	async householdId() {
		if (!this.household) {
			if (!this.token || Date.now() >= this.expiresAt)
				await this.login()
			const data = await this.api('GET', `/householdsEndUser?userId=${encodeURIComponent(this.userId)}`)
			const list = data && Array.isArray(data.households) ? data.households : []
			if (!list.length)
				throw new Error('this SharkNinja account has no household (no appliance registered?)')
			this.household = String(list[0])
		}
		return this.household
	}

	// Every appliance of the account, each with its registry, connectivity and telemetry.
	async devices() {
		const list = async () => {
			const household = await this.householdId()
			return this.api('GET', `/devicesEndUserController/${household}/users/${encodeURIComponent(this.userId)}` +
				'?includeRegistry=true&includeConnectivityStatus=true')
		}
		let data
		try {
			data = await list()
		} catch (err) {
			if (err.status !== 404)
				throw err
			this.household = null
			data = await list()
		}
		return data && Array.isArray(data.items) ? data.items.filter(d => d && typeof d === 'object') : []
	}

	// Ask the grill to end the running cook (the app's own "stop" order).
	async stopCook(deviceId) {
		const household = await this.householdId()
		const command = { id: 1000, mode: 'grill', temp: 0, 'seconds set': 0, smoke: 0, 'skip preheat': 0 }
		return this.api('PATCH', `/devicesEndUserController/${household}/devices/${encodeURIComponent(deviceId)}`,
			{ shadow: { properties: { desired: { Cook_Command: command } } } })
	}
}

module.exports = { NinjaCloud, AuthError, REGIONS }
