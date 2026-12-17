'use strict'
// What each cook mode of the Woodfire accepts. `wire` is the firmware's name.
// Grill mode has no °C target but three heat levels (Lo / Med / Hi); the grill
// itself reports them as a temperature, so they are shown and set as one here.
const MODES = {
	grill: { wire: 'grill', label: 'Grill', levels: true, min: 150, max: 260, temp: 260, minutes: 15, maxMinutes: 60, smoke: true },
	smoker: { wire: 'smoker', label: 'Smoker', min: 55, max: 210, temp: 110, minutes: 240, maxMinutes: 720, smoke: true, alwaysSmoke: true },
	bake: { wire: 'bake', label: 'Bake', min: 120, max: 210, temp: 180, minutes: 30, maxMinutes: 240, smoke: true },
	roast: { wire: 'roast', label: 'Roast', min: 120, max: 230, temp: 180, minutes: 25, maxMinutes: 240, smoke: true },
	aircrisp: { wire: 'air crisp', label: 'Air Crisp', min: 120, max: 240, temp: 200, minutes: 20, maxMinutes: 90, smoke: true },
	reheat: { wire: 'reheat', label: 'Reheat', min: 120, max: 210, temp: 170, minutes: 15, maxMinutes: 90 },
	dehydrate: { wire: 'dehydrate', label: 'Dehydrate', min: 40, max: 90, temp: 60, minutes: 360, maxMinutes: 1440 }
}

// The temperatures the three grill levels stand for in HomeKit.
const LEVEL_TEMPS = { 1: 150, 2: 200, 3: 260 }

const modeFor = name => MODES[String(name || '').toLowerCase().replace(/[\s_]/g, '')] || null

function levelFor(celsius) {
	if (celsius >= 1 && celsius <= 3) return Math.round(celsius)
	if (celsius < 175) return 1
	if (celsius < 215) return 2
	return 3
}

const clamp = (v, min, max) => Math.min(max, Math.max(min, v))

// The °C to show for a mode and what to put in the order for it.
function targetFor(mode, celsius) {
	if (mode.levels) {
		const level = levelFor(celsius)
		return { shown: LEVEL_TEMPS[level], wire: level }
	}
	const t = clamp(Math.round(celsius), mode.min, mode.max)
	return { shown: t, wire: t }
}

module.exports = { MODES, LEVEL_TEMPS, modeFor, levelFor, targetFor, clamp }
