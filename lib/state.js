'use strict'
// Turns one device record of the SharkNinja cloud into plain values for HomeKit.
// The grill's firmware reports JSON strings (GrillState, CookState, ProbeState);
// depending on the backend the keys come with or without spaces ("lid open" /
// "lidopen"), so everything is compared with spaces and underscores removed.

const PREHEAT = new Set(['preheat', 'preheating', 'start', 'ignition'])
const COOKING = new Set(['cooking', 'cook', 'heat'])
const REST = new Set(['rest', 'resting'])
const PAUSED = new Set(['flip', 'flipfood', 'getfood', 'lidopen', 'insertfood', 'addfood'])
const READY_PROMPTS = new Set(['done', 'getfood'])

const squash = v => String(v === undefined || v === null ? '' : v).toLowerCase().replace(/[\s_]/g, '')

function parse(raw) {
	if (typeof raw === 'string') {
		try { raw = JSON.parse(raw) } catch (err) { return {} }
	}
	return squashKeys(raw && typeof raw === 'object' ? raw : {})
}

function squashKeys(node) {
	if (Array.isArray(node))
		return node.map(squashKeys)
	if (node && typeof node === 'object')
		return Object.fromEntries(Object.entries(node).map(([k, v]) => [squash(k), squashKeys(v)]))
	return node
}

const obj = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {})

function num(v) {
	const n = typeof v === 'number' ? v : parseFloat(v)
	return Number.isFinite(n) ? n : null
}

// The chamber sensors report Fahrenheit; 0 or less means "no reading".
function fahrenheit(v) {
	const f = num(v)
	return f !== null && f > 0 ? Math.round((f - 32) * 5 / 9 * 10) / 10 : null
}

function stateName(v) {
	return squash(v && typeof v === 'object' ? v.state : v)
}

function phase(state) {
	if (PREHEAT.has(state)) return 'preheat'
	if (COOKING.has(state)) return 'cooking'
	if (REST.has(state)) return 'rest'
	if (PAUSED.has(state)) return 'paused'
	if (state === 'done') return 'done'
	return 'idle'
}

function grillFromDevice(device) {
	device = obj(device)
	const registry = obj(device.registry)
	const telemetry = obj(device.telemetry)
	const grill = parse(telemetry.GrillState)
	const cook = parse(telemetry.CookState)
	const probeState = parse(telemetry.ProbeState)
	const inputs = obj(grill.inputs)
	const temps = obj(inputs.temps)
	const online = obj(device.connectivityStatus).connected !== false

	const state = stateName(grill.state) || 'unknown'
	const cookState = stateName(cook.state)
	const prompt = squash(String(grill.message || '').split(':').pop())
	let current = phase(state)
	// Between "preheat finished" and "food added" only the cook state knows more.
	if (current === 'cooking' && PREHEAT.has(cookState) && prompt !== 'addfood')
		current = 'preheat'
	if (!online)
		current = 'idle'
	const cooking = ['preheat', 'cooking', 'rest', 'paused'].includes(current)

	const probes = (Array.isArray(probeState.probes) ? probeState.probes : []).slice(0, 2).map((p, index) => {
		p = obj(p)
		const plugged = !!num(p.pluggedin) && online
		const target = num(obj(p.mode).setpoint)
		const probePhase = stateName(p.state)
		return {
			index,
			plugged,
			// As the grill has it, for re-sending a running cook unchanged.
			set: !!num(p.active) && target && target > 0 ? target : null,
			active: plugged && !!num(p.active),
			temperature: plugged ? num(p.temp) : null,
			target: target && target > 0 ? target : null,
			progress: num(p.progress),
			state: probePhase || 'none',
			// "done", "donetimeout", "getfood": the meat reached its target.
			ready: plugged && !!num(p.active) && (probePhase.startsWith('done') || probePhase === 'getfood')
		}
	})

	const ready = online && (current === 'done' || (cooking && READY_PROMPTS.has(prompt)) ||
		((cooking || current === 'done') && probes.some(p => p.ready)))

	return {
		id: String(device.deviceId || ''),
		name: String(obj(device.metadata).deviceName || '').trim() || 'Ninja Grill',
		model: String(registry.modelNumber || 'Ninja Grill'),
		serial: String(registry.serialNumber || device.deviceId || 'unknown'),
		firmware: String(registry.oem_host_version || registry.Main_PCB_FW_Version || ''),
		online,
		poweredOn: online && !['poweredoff', 'unknown', ''].includes(state),
		state,
		phase: current,
		cooking,
		preheating: current === 'preheat',
		ready,
		prompt: prompt || null,
		mode: grill.mode ? squash(grill.mode) : null,
		setpoint: num(grill.setpoint),
		secondsLeft: cooking ? num(grill.secondsleft) : null,
		secondsSet: cooking ? num(grill.secondsset) : null,
		smoke: !!num(grill.smoke),
		lidOpen: !!num(obj(inputs.io).lidopen),
		grillTemperature: fahrenheit(temps.grill),
		airTemperature: fahrenheit(temps.air),
		probes,
		rssi: num(telemetry.RSSI),
		updatedAt: device.updatedAt || null
	}
}

// Only cooking appliances with a grill state are ours; the same account may hold vacuums etc.
function isGrill(device) {
	return !!obj(obj(device).telemetry).GrillState
}

module.exports = { grillFromDevice, isGrill, fahrenheit }
