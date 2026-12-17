'use strict'
const { NinjaCloud, AuthError } = require('./api')
const { grillFromDevice, isGrill } = require('./state')
const { MODES, modeFor, targetFor, clamp } = require('./modes')

const PLUGIN_NAME = 'homebridge-ninja-grill'
const PLATFORM_NAME = 'NinjaGrill'

const number = (v, min, max, fallback) => {
	const n = Number(v)
	return Number.isFinite(n) ? clamp(n, min, max) : fallback
}

class NinjaGrillPlatform {
	constructor(log, config, api) {
		this.log = log
		this.config = config || {}
		this.api = api
		this.accessories = new Map() // UUID -> accessory
		this.grills = new Map() // grill id -> last state
		this.pending = new Map() // grill id -> what we just asked for, until the grill shows it
		this.sliders = new Map() // grill id -> timer of a target temperature still being dragged
		this.queue = Promise.resolve() // one order to the cloud at a time
		this.failures = 0
		this.timer = null

		if (!this.config.email || !this.config.password) {
			this.log.error('No SharkNinja email / password in the config: nothing to do.')
			return
		}
		this.pollActive = number(this.config.pollActive, 5, 600, 10) * 1000
		this.pollIdle = number(this.config.pollIdle, 30, 3600, 60) * 1000
		this.showProbes = this.config.probes !== false
		this.control = this.config.control === true
		this.mode = modeFor(this.config.mode) || MODES.grill
		this.minutes = number(this.config.minutes, 1, this.mode.maxMinutes, this.mode.minutes)
		this.smoke = !!this.mode.alwaysSmoke || (this.config.smoke === true && !!this.mode.smoke)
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

	schedule(delay) {
		clearTimeout(this.timer)
		this.timer = setTimeout(() => this.poll(), delay)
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
				this.update(grill, seen)
				if (grill.poweredOn || this.pending.has(grill.id))
					delay = this.pollActive
			}
			if (!devices.length && !this.warnedEmpty) {
				this.warnedEmpty = true
				this.log.warn('The SharkNinja account has no connected grill.')
			}
			// Whatever is no longer wanted (a grill gone from the account, an option
			// switched off, the layout of an older version) leaves HomeKit too.
			for (const [uuid, accessory] of this.accessories) {
				if (!seen.has(uuid)) {
					this.log.info(`Removing ${accessory.displayName}.`)
					this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
					this.accessories.delete(uuid)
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
		this.schedule(delay)
	}

	// One accessory per sensor: the Home app names an accessory's only service after
	// the accessory, while services sharing one accessory get generic names.
	accessory(grill, kind, label, seen) {
		const { Service, Characteristic } = this.api.hap
		const uuid = this.api.hap.uuid.generate(`${PLUGIN_NAME}:${grill.id}:${kind}`)
		const base = /grill/i.test(grill.name) ? grill.name : `${grill.name} Grill`
		const name = label ? `${base} ${label}` : base
		seen.add(uuid)
		let accessory = this.accessories.get(uuid)
		if (!accessory) {
			accessory = new this.api.platformAccessory(name, uuid)
			this.accessories.set(uuid, accessory)
			this.api.registerPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory])
			this.log.info(`Added ${name}.`)
		}
		const info = accessory.getService(Service.AccessoryInformation)
		info.updateCharacteristic(Characteristic.Manufacturer, 'Ninja')
			.updateCharacteristic(Characteristic.Model, grill.model)
			.updateCharacteristic(Characteristic.SerialNumber, grill.serial.length > 1 ? grill.serial : 'unknown')
		accessory.ninjaName = name
		return accessory
	}

	service(accessory, type) {
		return accessory.getService(type) || accessory.addService(type, accessory.ninjaName)
	}

	update(grill, seen) {
		const { Service, Characteristic } = this.api.hap
		const before = this.grills.get(grill.id)
		this.grills.set(grill.id, grill)
		this.settle(grill)

		const temperature = (service, value, active) => {
			const c = service.getCharacteristic(Characteristic.CurrentTemperature)
			if (c.props.maxValue !== 500)
				c.setProps({ minValue: -40, maxValue: 500, minStep: 0.1 })
			// No reading (probe unplugged, grill switched off): the last one stays.
			if (value !== null)
				c.updateValue(clamp(value, -40, 500))
			return active && value !== null
		}
		const occupancy = (kind, label, on) => {
			this.service(this.accessory(grill, kind, label, seen), Service.OccupancySensor)
				.updateCharacteristic(Characteristic.OccupancyDetected, on ? 1 : 0)
				.updateCharacteristic(Characteristic.StatusActive, grill.online)
		}

		if (this.control) {
			const accessory = this.accessory(grill, 'thermostat', '', seen)
			const s = this.service(accessory, Service.Thermostat)
			temperature(s, grill.grillTemperature, grill.poweredOn)
			this.thermostat(grill, accessory, s)
		} else {
			const s = this.service(this.accessory(grill, 'temperature', '', seen), Service.TemperatureSensor)
			s.updateCharacteristic(Characteristic.StatusActive, temperature(s, grill.grillTemperature, grill.poweredOn))
		}

		this.service(this.accessory(grill, 'lid', 'Lid', seen), Service.ContactSensor)
			.updateCharacteristic(Characteristic.ContactSensorState, grill.lidOpen
				? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
				: Characteristic.ContactSensorState.CONTACT_DETECTED)
			.updateCharacteristic(Characteristic.StatusActive, grill.online)

		occupancy('preheating', 'Preheating', grill.preheating)
		occupancy('cooking', 'Cooking', grill.cooking)
		occupancy('ready', 'Food Ready', grill.ready)

		if (this.showProbes) {
			for (const probe of grill.probes) {
				const s = this.service(this.accessory(grill, `probe-${probe.index}`, `Probe ${probe.index + 1}`, seen),
					Service.TemperatureSensor)
				s.updateCharacteristic(Characteristic.StatusActive, temperature(s, probe.temperature, probe.plugged))
			}
		}

		this.logChanges(grill, before)
	}

	// ---- control: a thermostat that is "Heat" while the grill cooks ----

	// The target the running cook has, as HomeKit shows it.
	liveTarget(grill) {
		if (!grill.cooking || !grill.setpoint)
			return null
		const mode = modeFor(grill.mode)
		return mode ? targetFor(mode, grill.setpoint).shown : clamp(grill.setpoint, 40, 260)
	}

	// The target shown: what we just asked for, else what the running cook has,
	// else what the next start will use.
	target(grill, accessory) {
		const pending = this.pending.get(grill.id)
		if (pending && pending.target)
			return pending.target
		return this.liveTarget(grill) || targetFor(this.mode, Number(accessory.context.target) || this.mode.temp).shown
	}

	// Our own request stands until the grill shows it, or 45 s at most.
	settle(grill) {
		const pending = this.pending.get(grill.id)
		if (!pending)
			return
		const shown = 'on' in pending ? pending.on === grill.cooking : pending.target === this.liveTarget(grill)
		if (shown || Date.now() > pending.until)
			this.pending.delete(grill.id)
	}

	thermostat(grill, accessory, s) {
		const { Characteristic } = this.api.hap
		const Target = Characteristic.TargetHeatingCoolingState
		const Current = Characteristic.CurrentHeatingCoolingState
		const state = s.getCharacteristic(Target)
		const target = s.getCharacteristic(Characteristic.TargetTemperature)
		if (!s.ninjaHandlers) {
			s.ninjaHandlers = true
			state.setProps({ validValues: [Target.OFF, Target.HEAT] })
			target.value = this.target(grill, accessory) // the default (10) is outside the range
			target.setProps({ minValue: 40, maxValue: 260, minStep: 5 })
			s.getCharacteristic(Characteristic.TemperatureDisplayUnits)
				.setProps({ validValues: [Characteristic.TemperatureDisplayUnits.CELSIUS] })
				.updateValue(Characteristic.TemperatureDisplayUnits.CELSIUS)
			state.onSet(value => this.setPower(grill.id, accessory, value === Target.HEAT))
			target.onSet(value => this.setTarget(grill.id, accessory, Number(value)))
		}
		const pending = this.pending.get(grill.id)
		const on = pending && 'on' in pending ? pending.on : grill.cooking
		state.updateValue(on ? Target.HEAT : Target.OFF)
		// "Heating" only while it really heats: not while it waits for you or rests.
		s.updateCharacteristic(Current, ['preheat', 'cooking'].includes(grill.phase) ? Current.HEAT : Current.OFF)
		target.updateValue(this.target(grill, accessory))
	}

	refresh(id) {
		const grill = this.grills.get(id)
		if (grill)
			this.update(grill, new Set(this.accessories.keys()))
	}

	enqueue(job) {
		const run = this.queue.then(job)
		this.queue = run.catch(() => {})
		return run
	}

	// What to send for a fresh cook, or for the running one with a new temperature.
	order(grill, accessory, celsius) {
		if (grill.cooking) {
			const mode = modeFor(grill.mode)
			if (!mode)
				throw new Error(`unknown cook mode "${grill.mode}"`)
			const seconds = grill.preheating ? grill.secondsSet || grill.secondsLeft : grill.secondsLeft
			if (!seconds || seconds <= 0)
				throw new Error('the cook timer has run out')
			const t = targetFor(mode, celsius)
			return {
				shown: t.shown, mode, running: true,
				settings: {
					mode: mode.wire, seconds, temp: t.wire,
					smoke: mode.alwaysSmoke || (grill.smoke && !!mode.smoke),
					skipPreheat: !grill.preheating,
					probes: grill.probes.map(p => p.set)
				}
			}
		}
		const t = targetFor(this.mode, celsius)
		return {
			shown: t.shown, mode: this.mode, running: false,
			settings: { mode: this.mode.wire, seconds: this.minutes * 60, temp: t.wire, smoke: this.smoke }
		}
	}

	async send(id, accessory, celsius) {
		const grill = this.grills.get(id)
		const order = this.order(grill, accessory, celsius)
		const what = `${order.mode.label} at ${order.mode.levels ? ['', 'Lo', 'Med', 'Hi'][order.settings.temp] : order.settings.temp + ' °C'}`
		this.log.info(`${grill.name}: ${order.running ? 'changing the cook to' : 'starting'} ${what}` +
			(order.running ? '' : `, ${this.minutes} min`) + ' (from HomeKit).')
		await this.cloud.startCook(id, order.settings, {
			running: order.running,
			// A fresh start also counts as confirmed once the grill shows a cook in that mode.
			applied: order.running ? null : device => {
				const now = grillFromDevice(device)
				return now.cooking && modeFor(now.mode) === order.mode
			}
		})
		this.log.info(`${grill.name}: the grill confirmed.`)
	}

	setPower(id, accessory, on) {
		const grill = this.grills.get(id)
		if (!grill || on === grill.cooking)
			return
		this.pending.set(id, { on, until: Date.now() + 45000 })
		// HomeKit gets its answer at once; the outcome follows in the log and on the tile.
		this.enqueue(async () => {
			try {
				if (on) {
					await this.send(id, accessory, Number(accessory.context.target) || this.mode.temp)
				} else {
					await this.cloud.stopCook(id)
					this.log.info(`${grill.name}: stop requested from HomeKit.`)
				}
				this.schedule(2000)
			} catch (err) {
				this.log.warn(`${grill.name}: could not ${on ? 'start' : 'stop'} the cook: ${err.message}`)
				this.pending.delete(id)
				this.refresh(id)
			}
		})
	}

	setTarget(id, accessory, celsius) {
		const grill = this.grills.get(id)
		if (!grill)
			return
		if (!grill.cooking) {
			// Not cooking: this is the temperature the next start will use.
			accessory.context.target = targetFor(this.mode, celsius).shown
			setTimeout(() => this.refresh(id), 300)
			return
		}
		// A dragged slider sends many values: act on the one it rests on.
		clearTimeout(this.sliders.get(id))
		this.sliders.set(id, setTimeout(() => this.enqueue(async () => {
			const now = this.grills.get(id)
			if (!now || !now.cooking)
				return
			try {
				const shown = this.order(now, accessory, celsius).shown
				if (shown === this.target(now, accessory))
					return this.refresh(id)
				this.pending.set(id, { target: shown, until: Date.now() + 45000 })
				await this.send(id, accessory, celsius)
				this.schedule(2000)
			} catch (err) {
				this.log.warn(`${now.name}: could not change the temperature: ${err.message}`)
				this.pending.delete(id)
			}
			this.refresh(id)
		}), 1500))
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
