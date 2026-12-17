<p align="center">
  <img src="https://raw.githubusercontent.com/adisharabani/Homebridge-ninja-grill/main/branding/icon.png" width="140" alt="Ninja Woodfire Grill for Homebridge">
</p>

# Ninja Woodfire Grill for Homebridge

`homebridge-ninja-grill`, by Adish

A [Homebridge](https://homebridge.io) plugin that shows a connected **Ninja Woodfire** grill in Apple HomeKit.

It talks to the grill through the SharkNinja cloud (the same one the Ninja app uses) and gives you one tile per thing, each named after the grill:

| In the Home app | What it is |
|---|---|
| **Ninja Grill** | The grill's own temperature, in °C. With `control` on it is a thermostat that also starts, stops and sets the cook (below) |
| **Ninja Grill Preheating** | Occupancy sensor: on while the grill preheats. When it goes off, the grill is hot and waiting for the food |
| **Ninja Grill Cooking** | Occupancy sensor: on while a cook is running (preheat, cooking, resting, waiting for you to flip) |
| **Ninja Grill Food Ready** | Occupancy sensor: on when a probe reaches its target or the grill says it's done |
| **Ninja Grill Lid** | Contact sensor: open / closed |
| **Ninja Grill Probe 1 / Probe 2** | The food probes' temperatures (marked inactive while unplugged) |

The sensors are what make it useful: turn on notifications for *Preheating* and *Food Ready* in the Home app and your phone tells you when to put the steak on and when it hits its target, or build automations ("when Cooking starts, turn on the patio lights").

## Control (optional)

Set `"control": true` and the **Ninja Grill** tile becomes a thermostat:

- **Heat** starts a cook in the configured `mode` (the grill preheats first), **Off** stops it.
- The **temperature** is the target. Set it before starting, or change it while the grill is cooking: the running cook carries on with its remaining time, smoke setting and probe targets.
- In **Grill** mode the grill has three heat levels instead of a temperature. They are shown as 150 °C (Lo), 200 °C (Med) and 260 °C (Hi); whatever you set snaps to the nearest.
- The cook time for a start from HomeKit is `minutes`; the timer runs once preheating is over and the food is in. Change it at the grill as usual.

Every order is checked: if the grill doesn't confirm it within about 20 seconds (it's offline, asleep, or busy), the order is taken back, the tile returns to what the grill is really doing, and the log says so. An order never waits around to fire later.

**A grill that lights itself is a real risk.** It will heat with the lid closed and whatever is on or near it. Leave `control` off unless the grill only has power when you mean to cook, and think twice before putting the tile in automations or giving others access to it.

## Status

- Reading is tested on a **Woodfire Pro Connect XL (OG900‑EU)** with a European account. Other connected Woodfire models that the Ninja app shows should work the same way.
- **Control is new**: it sends the same orders as the app, but has seen little real-world use. In particular a grill whose panel is switched off may not take a start from the cloud; the order is then taken back.
- **North America is untested**: SharkNinja's US login is stricter about non-app clients and may refuse the sign-in.
- This uses an unofficial, reverse-engineered API. SharkNinja can change it at any time. Not affiliated with or endorsed by SharkNinja.

## Install

```sh
npm install -g github:adisharabani/Homebridge-ninja-grill
```

(or, on a Homebridge image, `npm install github:adisharabani/Homebridge-ninja-grill` in the Homebridge folder).

## Configure

In the Homebridge UI open the plugin's settings, or add to `config.json`:

```json
{
  "platform": "NinjaGrill",
  "name": "Ninja Grill",
  "email": "you@example.com",
  "password": "your Ninja app password",
  "region": "EU"
}
```

| Option | Default | |
|---|---|---|
| `email`, `password` | – | The account you use in the Ninja app. Sign-in with Apple / Google accounts can't be used: set a password for the account first |
| `region` | `EU` | `EU` or `NA` |
| `probes` | `true` | Show the two food probes |
| `control` | `false` | Make the grill tile a thermostat that starts, stops and sets the cook |
| `mode` | `grill` | Cook mode for a start from HomeKit: `grill`, `smoker`, `bake`, `roast`, `aircrisp`, `reheat`, `dehydrate` |
| `minutes` | the mode's usual | Cook time for a start from HomeKit (Grill: 15) |
| `smoke` | `false` | Woodfire smoke flavour for a start from HomeKit |
| `pollActive` | `10` | Seconds between readings while the grill is switched on |
| `pollIdle` | `60` | Seconds between readings while it is off |

Every grill in the account is added by itself. Running the plugin as a child bridge is recommended.

## Good to know

- A switched-off grill reports only now and then, so its temperature can lag (it is marked inactive meanwhile).
- HomeKit has no "grill" type, which is why this is a set of tiles. Each is its own accessory, because the Home app gives generic names ("Temperature Sensor 2") to sensors that share one. Rename or regroup them as you like; the names stick.
- If the cloud can't be reached the plugin keeps the last values, says so once in the log, and carries on when it's back.
- No dependencies: it needs Node.js 20 or newer.

## Credits

The cloud protocol was worked out by the [coxtor/ninja-woodfire-integration](https://github.com/coxtor/ninja-woodfire-integration) project for Home Assistant (MIT). This plugin is an independent implementation for Homebridge.

## License

MIT
