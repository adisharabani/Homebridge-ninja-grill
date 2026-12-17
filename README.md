# homebridge-ninja-grill

A [Homebridge](https://homebridge.io) plugin that shows a connected **Ninja Woodfire** grill in Apple HomeKit.

It reads the grill through the SharkNinja cloud (the same one the Ninja app uses) and gives you:

| In the Home app | What it is |
|---|---|
| **Grill** temperature | The grill's own temperature, in °C |
| **Probe 1 / Probe 2** temperature | The food probes (marked inactive while unplugged) |
| **Lid** contact sensor | Open / closed |
| **Cooking** occupancy sensor | On while a cook is running (preheat, cooking, resting, waiting for you to flip) |
| **Food Ready** occupancy sensor | On when a probe reaches its target or the grill says it's done |
| **Cook** switch (optional) | On while cooking; turning it **off stops the cook**. It never starts one |

The sensors are what make it useful: turn on notifications for *Food Ready* in the Home app and your phone tells you when the steak hits its target, or build automations ("when Cooking starts, turn on the patio lights").

Starting a cook from HomeKit is deliberately not possible: a grill shouldn't light itself because of a mistapped tile.

## Status

- Tested on a **Woodfire Pro Connect XL (OG900‑EU)** with a European account. Other connected Woodfire models that the Ninja app shows should work the same way.
- **North America is untested**: SharkNinja's US login is stricter about non-app clients and may refuse the sign-in.
- The optional stop switch sends the same "stop" order as the app, but treat it as experimental.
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
| `allowStop` | `false` | Add the **Cook** switch that can stop a running cook |
| `pollActive` | `10` | Seconds between readings while the grill is switched on |
| `pollIdle` | `60` | Seconds between readings while it is off |

Every grill in the account is added by itself. Running the plugin as a child bridge is recommended.

## Good to know

- A switched-off grill stops reporting, so the temperature shown is its last reading (marked inactive) until you switch it on again.
- HomeKit has no "grill" type, which is why this is a set of sensors, each named after the grill ("Ninja Grill Lid", "Ninja Grill Food Ready" …). Rename or regroup the tiles in the Home app as you like; the names stick.
- If the cloud can't be reached the plugin keeps the last values, says so once in the log, and carries on when it's back.
- No dependencies: it needs Node.js 20 or newer.

## Credits

The cloud protocol was worked out by the [coxtor/ninja-woodfire-integration](https://github.com/coxtor/ninja-woodfire-integration) project for Home Assistant (MIT). This plugin is an independent implementation for Homebridge.

## License

MIT
