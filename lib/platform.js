'use strict'
const { NinjaCloud, AuthError } = require('./api')
const { grillFromDevice, isGrill } = require('./state')

const PLUGIN_NAME = 'homebridge-ninja-grill'
const PLATFORM_NAME = 'NinjaGrill'

const clamp = (v, min, max, fallback) => {
	const n = Number(v)
	return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

class NinjaGrillPlatform {
	constructor(log, config, api) {
		this.log = log
		this.config = config || {}
		this.api = api
		this.accessories = new Map() // UUID -> accessory
		this.grills = new Map() // UUID -> last state
		this.failures = 0
		this.timer = null

		if (!this.config.email || !this.config.password) {
			this.log.error('No SharkNinja email / password in the config: nothing to do.')
			return
		}
		this.pollActive = clamp(this.config.pollActive, 5, 600, 10) * 1000
		this.pollIdle = clamp(this.config.pollIdle, 30, 3600, 60) * 1000
		this.showProbes = this.config.probes !== false
		this.allowStop = this.config.allowStop === true
		this.cloud = new NinjaCloud({
			email: this.config.email,
			password: this.config.password,
			region: this.config.region || 'EU'
		})

		api.on('didFinishLaunching', () => this.poll())
		api.on('shutdown', () => clearTimeout(this.timer))
	}

	configureAccessory(accessory) {
		this.accessories.set(accessory.UUID, accessory)
	}

	async poll() {
		let delay = this.pollIdle
		try {
			const devices = (await this.cloud.devices()).filter(isGrill)
			if (this.failures)
				this.log.info('SharkNinja cloud is answering again.')
			this.failures = 0
			const seen = new Set()
			for (const device of devices) {
				const grill = grillFromDevice(device)
				if (!grill.id)
					continue
				const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${grill.id}`)
				seen.add(uuid)
				this.update(uuid, grill)
				if (grill.poweredOn)
					delay = this.pollActive
			}
			if (!devices.length && !this.warnedEmpty) {
				this.warnedEmpty = true
				this.log.warn('The SharkNinja account has no connected grill.')
			}
			// A grill removed from the account goes from HomeKit too.
			for (const [uuid, accessory] of this.accessories) {
				if (!seen.has(uuid)) {
					this.log.info(`Removing ${accessory.displayName}: no longer in the account.`)
					this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
					this.accessories.delete(uuid)
					this.grills.delete(uuid)
				}
			}
		} catch (err) {
			// Say it once, then stay quiet until it works again; keep the last values.
			if (!this.failures)
				this.log.warn(`Cannot read the grill: ${err.message}`)
			else
				this.log.debug(`Still failing: ${err.message}`)
			this.failures++
			// A refused login will not fix itself quickly: don't hammer the login server.
			if (err instanceof AuthError)
				delay = Math.max(this.pollIdle, 10 * 60 * 1000)
			else if ([...this.grills.values()].some(g => g.poweredOn))
				delay = this.pollActive * 2
		}
		this.timer = setTimeout(() => this.poll(), delay)
	}

	update(uuid, grill) {
		const { Service, Characteristic } = this.api.hap
		let accessory = this.accessories.get(uuid)
		if (!accessory) {
			accessory = new this.api.platformAccessory(grill.name, uuid)
			this.accessories.set(uuid, accessory)
			this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
			this.log.info(`Added ${grill.name} (${grill.model}).`)
		}
		const before = this.grills.get(uuid)
		this.grills.set(uuid, grill)

		const info = accessory.getService(Service.AccessoryInformation)
		info.updateCharacteristic(Characteristic.Manufacturer, 'Ninja')
			.updateCharacteristic(Characteristic.Model, grill.model)
			.updateCharacteristic(Characteristic.SerialNumber, grill.serial)
		if (/^\d+(\.\d+){0,2}$/.test(grill.firmware))
			info.updateCharacteristic(Characteristic.FirmwareRevision, grill.firmware)

		const wanted = new Set()
		// Tiles stand on their own in the Home app, so each carries the grill's name.
		const base = /grill/i.test(grill.name) ? grill.name : `${grill.name} Grill`
		const service = (type, label, subtype) => {
			const name = label ? `${base} ${label}` : base
			wanted.add(subtype)
			let s = accessory.getServiceById(type, subtype)
			if (!s) {
				s = accessory.addService(type, name, subtype)
				s.addOptionalCharacteristic(Characteristic.ConfiguredName)
				s.updateCharacteristic(Characteristic.ConfiguredName, name)
			}
			return s
		}
		const temperature = (name, subtype, value, active) => {
			const s = service(Service.TemperatureSensor, name, subtype)
			const c = s.getCharacteristic(Characteristic.CurrentTemperature)
			if (c.props.maxValue !== 500)
				c.setProps({ minValue: -40, maxValue: 500, minStep: 0.1 })
			// No reading (probe unplugged, sensor idle): keep the last one, marked inactive.
			if (value !== null)
				c.updateValue(Math.min(500, Math.max(-40, value)))
			s.updateCharacteristic(Characteristic.StatusActive, active && value !== null)
		}

		// A switched-off grill stops reporting: its last temperature stays, marked inactive.
		temperature('', 'grill-temp', grill.grillTemperature, grill.poweredOn)

		service(Service.ContactSensor, 'Lid', 'lid')
			.updateCharacteristic(Characteristic.ContactSensorState, grill.lidOpen
				? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
				: Characteristic.ContactSensorState.CONTACT_DETECTED)
			.updateCharacteristic(Characteristic.StatusActive, grill.online)

		service(Service.OccupancySensor, 'Cooking', 'cooking')
			.updateCharacteristic(Characteristic.OccupancyDetected, grill.cooking ? 1 : 0)
			.updateCharacteristic(Characteristic.StatusActive, grill.online)

		service(Service.OccupancySensor, 'Food Ready', 'ready')
			.updateCharacteristic(Characteristic.OccupancyDetected, grill.ready ? 1 : 0)
			.updateCharacteristic(Characteristic.StatusActive, grill.online)

		if (this.showProbes) {
			for (const probe of grill.probes)
				temperature(`Probe ${probe.index + 1}`, `probe-${probe.index}`, probe.temperature, probe.plugged)
		}

		if (this.allowStop) {
			const s = service(Service.Switch, 'Cook', 'cook')
			const on = s.getCharacteristic(Characteristic.On)
			if (!s.ninjaHandlers) {
				s.ninjaHandlers = true
				on.onGet(() => !!(this.grills.get(uuid) || {}).cooking)
				on.onSet(value => this.setCook(uuid, s, value))
			}
			on.updateValue(grill.cooking)
		}

		// Whatever an earlier version or config added and is not wanted now.
		for (const s of accessory.services.slice()) {
			if (s.subtype && !wanted.has(s.subtype))
				accessory.removeService(s)
		}

		this.logChanges(grill, before)
	}

	// The switch only ever stops a cook: a grill is not something to light remotely.
	async setCook(uuid, service, value) {
		const { Characteristic, HapStatusError, HAPStatus } = this.api.hap
		const grill = this.grills.get(uuid)
		const revert = () => setTimeout(() =>
			service.updateCharacteristic(Characteristic.On, !!(this.grills.get(uuid) || {}).cooking), 500)
		if (value) {
			if (!grill || !grill.cooking) {
				this.log.info('Starting a cook from HomeKit is not supported; start it at the grill.')
				revert()
			}
			return
		}
		if (!grill || !grill.cooking)
			return
		try {
			await this.cloud.stopCook(grill.id)
			this.log.info(`${grill.name}: stop requested from HomeKit.`)
			clearTimeout(this.timer)
			this.timer = setTimeout(() => this.poll(), 3000)
		} catch (err) {
			this.log.warn(`${grill.name}: could not stop the cook: ${err.message}`)
			revert()
			throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE)
		}
	}

	logChanges(grill, before) {
		if (!before) {
			this.log.info(`${grill.name}: ${!grill.online ? 'offline' : grill.poweredOn ? grill.phase : 'switched off'}`)
			return
		}
		if (before.online !== grill.online)
			this.log.info(`${grill.name} is ${grill.online ? 'online' : 'offline'}.`)
		if (before.phase !== grill.phase) {
			const left = grill.secondsLeft ? `, ${Math.round(grill.secondsLeft / 60)} min left` : ''
			this.log.info(`${grill.name}: ${before.phase} → ${grill.phase}` +
				(grill.cooking && grill.mode ? ` (${grill.mode}${left})` : ''))
		}
		if (before.lidOpen !== grill.lidOpen)
			this.log.debug(`${grill.name}: lid ${grill.lidOpen ? 'opened' : 'closed'}.`)
		if (!before.ready && grill.ready)
			this.log.info(`${grill.name}: food is ready.`)
	}
}

module.exports = { NinjaGrillPlatform, PLUGIN_NAME, PLATFORM_NAME }
