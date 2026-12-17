'use strict'
const test = require('node:test')
const assert = require('node:assert')
const { modeFor, targetFor, levelFor } = require('../lib/modes')

test('modes are found however they are spelled', () => {
	assert.strictEqual(modeFor('Air Crisp').wire, 'air crisp')
	assert.strictEqual(modeFor('aircrisp').wire, 'air crisp')
	assert.strictEqual(modeFor('nope'), null)
})

test('grill mode: a temperature becomes a heat level and back', () => {
	assert.deepStrictEqual([150, 170, 180, 200, 220, 260].map(levelFor), [1, 1, 2, 2, 3, 3])
	assert.deepStrictEqual(targetFor(modeFor('grill'), 190), { shown: 200, wire: 2 })
	assert.deepStrictEqual(targetFor(modeFor('grill'), 3), { shown: 260, wire: 3 })
})

test('other modes: clamped to what the mode accepts', () => {
	assert.deepStrictEqual(targetFor(modeFor('roast'), 300), { shown: 230, wire: 230 })
	assert.deepStrictEqual(targetFor(modeFor('dehydrate'), 60), { shown: 60, wire: 60 })
})
