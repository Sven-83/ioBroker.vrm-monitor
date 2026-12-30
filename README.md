![Logo](admin/vrm-monitor.png)

# ioBroker.vrm-monitor

Reads a Victron installation (for example in a camper) from the VRM portal. Reads only by default; switching the inverter/charger has to be allowed in the settings.

## Deutsch

- Liest Batterie, Solar, Verbrauch, Landstrom, Tanks, Temperaturen und aktive Alarme über die offizielle VRM-API.
- Der normale Abruf läuft über das Internet, nicht über das Fahrzeug: kein zusätzlicher Datenverbrauch über dessen Mobilfunk.
- Die Werte sind so alt wie das Protokollierungsintervall am GX-Gerät. `lastUpdate` nennt den Zeitpunkt, `online` wird `false`, wenn die Werte zu alt sind.
- Einrichten: Anlagen-ID (Zahl in der Adresse der VRM-Seite) und Zugriffstoken (VRM: Präferenzen, Integrationen, Zugriffstoken) eintragen. Der Token wird verschlüsselt gespeichert.
- Meldungen per Telegram (ab Werk aus): Akku bei 20 %, bei 10 % und kein Kontakt bei niedrigem Akku. Jede kommt einmal, erst über 30 % wieder.
- Schalten (ab Werk aus): `inverter.mode` nimmt 1 nur Ladegerät, 2 nur Wechselrichter, 3 ein, 4 aus. Der Wert wird erst bestätigt, wenn das Gerät ihn meldet; `control.error` nennt sonst den Grund. Ein Befehl wird nie wiederholt. **Achtung:** Hängt der Internetzugang des Fahrzeugs an 230 V, lässt sich „aus“ nicht aus der Ferne zurücknehmen.
- Live-Werte: `live.request` auf `true` holt 3 Minuten lang Werte direkt vom Fahrzeug (Akku, Solar, Verbrauch, Landstrom, MultiPlus), nach dem Schalten geschieht das 10 Minuten lang von selbst. `live.active` zeigt, ob sie ankommen. Nur in dieser Zeit sendet das Fahrzeug mehr über den Mobilfunk.
- Für Live-Werte und zum Schalten fragt der Adapter bei VRM den Benutzernamen (E-Mail-Adresse) ab und meldet sich damit am MQTT-Server von Victron an. Die Adresse wird nicht gespeichert und nicht protokolliert.

## English

- Reads battery, solar, consumption, shore power, tanks, temperatures and active alarms from the official VRM API.
- Normal requests go to the portal, not to the vehicle: no extra mobile data is used there.
- Values are as old as the logging interval of the GX device. `lastUpdate` holds the time, `online` turns `false` when the values are too old.
- Setup: enter the installation id (number in the address of the VRM page) and an access token (VRM: Preferences, Integrations, Access tokens). The token is stored encrypted.
- Messages by Telegram (off by default): battery at 20 %, at 10 % and no contact with a low battery. Each comes once and is armed again above 30 %.
- Switching (off by default): `inverter.mode` takes 1 charger only, 2 inverter only, 3 on, 4 off. The value is confirmed only when the device reports it; otherwise `control.error` holds the reason. A command is never repeated. **Note:** if the vehicle's internet access runs on AC power, "off" cannot be undone remotely.
- Live values: `live.request` = `true` reads directly from the vehicle for 3 minutes (battery, solar, consumption, shore power, MultiPlus); after switching this happens for 10 minutes on its own. `live.active` tells whether they arrive. Only then does the vehicle send more over mobile data.
- For live values and for switching the adapter asks VRM for the user name (e-mail address) and logs in to Victron's MQTT server with it. The address is neither stored nor logged.

Not affiliated with Victron Energy.

## Changelog

### **WORK IN PROGRESS**

- (Sven-83) live values on request and after switching

### 0.0.1 (2026-12-27)

- (Sven-83) initial release

## License

MIT License

Copyright (c) 2026 Sven-83
