'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { grillFromDevice, isGrill, fahrenheit } = require('../lib/state')

// Shapes as the cloud sends them; identifiers are made up.
function device({ grill, cook = { state: { state: 'none' } }, probes, connected = true }) {
	const idle = { name: 'probe1', pluggedin: 0, active: 0, temp: 0, progress: 100 }
	return {
		deviceId: 'device-0001',
		metadata: { deviceName: 'Test Grill' },
		registry: { modelNumber: 'OG900-EU', serialNumber: 'SN0000000000', oem_host_version: '1.2.3' },
		connectivityStatus: { connected },
		updatedAt: '2026-01-01T12:00:00.000Z',
		telemetry: {
			RSSI: -60,
			GrillState: JSON.stringify(grill),
			CookState: JSON.stringify(cook),
			ProbeState: JSON.stringify({ probes: probes || [{ ...idle, name: 'probe0' }, idle] })
		}
	}
}
const inputs = (grill, lidopen = 0) => ({ temps: { grill, air: 0, smoke: 0, main: 6542.4 }, io: { lidopen } })

test('fahrenheit to celsius, no reading for 0', () => {
	assert.strictEqual(fahrenheit(402), 205.6)
	assert.strictEqual(fahrenheit(0), null)
	assert.strictEqual(fahrenheit('x'), null)
})

test('powered off, still warm', () => {
	const g = grillFromDevice(device({ grill: { state: 'poweredOFF', message: '', inputs: inputs(192.5) } }))
	assert.strictEqual(g.name, 'Test Grill')
	assert.strictEqual(g.model, 'OG900-EU')
	assert.strictEqual(g.phase, 'idle')
	assert.strictEqual(g.cooking, false)
	assert.strictEqual(g.poweredOn, false)
	assert.strictEqual(g.ready, false)
	assert.strictEqual(g.lidOpen, false)
	assert.strictEqual(g.grillTemperature, 89.2)
	assert.deepStrictEqual(g.probes.map(p => p.plugged), [false, false])
})

test('a finished probe left over from the last cook is not "ready" once the grill is off', () => {
	const g = grillFromDevice(device({
		grill: { state: 'poweredOFF', message: '', inputs: inputs(150) },
		probes: [{ name: 'probe0', pluggedin: 0, active: 1, temp: 0, progress: 100,
			mode: { mode: 'preset', setpoint: 59 }, state: { state: 'donetimeout' } }]
	}))
	assert.strictEqual(g.ready, false)
	assert.strictEqual(g.probes[0].temperature, null)
})

test('cooking with a probe in', () => {
	const g = grillFromDevice(device({
		grill: { state: 'cooking', mode: 'grill', setpoint: 3, secondsset: 600, secondsleft: 540,
			message: '', inputs: inputs(402) },
		cook: { state: { state: 'heat' } },
		probes: [{ name: 'probe0', pluggedin: 1, active: 1, temp: 18.3, progress: 12,
			mode: { mode: 'preset', setpoint: 59 }, state: { state: 'cooking' } }]
	}))
	assert.strictEqual(g.phase, 'cooking')
	assert.strictEqual(g.cooking, true)
	assert.strictEqual(g.poweredOn, true)
	assert.strictEqual(g.secondsLeft, 540)
	assert.strictEqual(g.grillTemperature, 205.6)
	assert.strictEqual(g.probes[0].temperature, 18.3)
	assert.strictEqual(g.probes[0].target, 59)
	assert.strictEqual(g.ready, false)
})

test('the spaced spelling of the older backend reads the same', () => {
	const g = grillFromDevice(device({
		grill: { state: 'cooking', mode: 'air crisp', 'seconds left': 100, message: '',
			inputs: { temps: { grill: 300 }, io: { 'lid open': 1 } } },
		probes: [{ name: 'probe0', 'plugged in': 1, active: 1, temp: 40, state: 'cooking' }]
	}))
	assert.strictEqual(g.lidOpen, true)
	assert.strictEqual(g.secondsLeft, 100)
	assert.strictEqual(g.mode, 'aircrisp')
	assert.strictEqual(g.probes[0].plugged, true)
})

test('preheating', () => {
	const g = grillFromDevice(device({
		grill: { state: 'preheat', mode: 'grill', message: '', inputs: inputs(150) },
		cook: { state: { state: 'preheat', progress: 40 } }
	}))
	assert.strictEqual(g.phase, 'preheat')
	assert.strictEqual(g.cooking, true)
})

test('food ready: probe reached its target, or the grill says done', () => {
	const probe = grillFromDevice(device({
		grill: { state: 'cooking', mode: 'grill', message: '8:getfood', inputs: inputs(400) },
		probes: [{ name: 'probe0', pluggedin: 1, active: 1, temp: 59, progress: 100, state: { state: 'done' } }]
	}))
	assert.strictEqual(probe.ready, true)
	const done = grillFromDevice(device({ grill: { state: 'done', message: '4:done', inputs: inputs(380) } }))
	assert.strictEqual(done.ready, true)
	assert.strictEqual(done.cooking, false)
})

test('offline: nothing is cooking, whatever the last telemetry said', () => {
	const g = grillFromDevice(device({
		grill: { state: 'cooking', mode: 'grill', message: '', inputs: inputs(400) }, connected: false
	}))
	assert.strictEqual(g.online, false)
	assert.strictEqual(g.cooking, false)
	assert.strictEqual(g.ready, false)
})

test('garbage in, defaults out', () => {
	const g = grillFromDevice({ deviceId: 'x', telemetry: { GrillState: '{not json', ProbeState: 7 } })
	assert.strictEqual(g.state, 'unknown')
	assert.strictEqual(g.grillTemperature, null)
	assert.deepStrictEqual(g.probes, [])
	assert.doesNotThrow(() => grillFromDevice(null))
	assert.strictEqual(isGrill({ telemetry: {} }), false)
	assert.strictEqual(isGrill(null), false)
})
