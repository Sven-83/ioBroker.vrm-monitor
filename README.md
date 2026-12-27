![Logo](admin/vrm-monitor.png)

# ioBroker.vrm-monitor

Reads a Victron installation (for example in a camper) from the VRM portal. **Read only**, nothing is ever switched.

## Deutsch

- Liest Batterie, Solar, Verbrauch, Landstrom, Tanks, Temperaturen und aktive Alarme über die offizielle VRM-API.
- Der Abruf läuft über das Internet, nicht über das Fahrzeug: kein zusätzlicher Datenverbrauch über dessen Mobilfunk.
- Die Werte sind so alt wie das Protokollierungsintervall am GX-Gerät. `lastUpdate` nennt den Zeitpunkt, `online` wird `false`, wenn die Werte zu alt sind.
- Einrichten: Anlagen-ID (Zahl in der Adresse der VRM-Seite) und Zugriffstoken (VRM: Präferenzen, Integrationen, Zugriffstoken) eintragen. Der Token wird verschlüsselt gespeichert.
- Meldungen per Telegram (ab Werk aus): Akku bei 20 %, bei 10 % und kein Kontakt bei niedrigem Akku. Jede kommt einmal, erst über 30 % wieder.

## English

- Reads battery, solar, consumption, shore power, tanks, temperatures and active alarms from the official VRM API.
- Requests go to the portal, not to the vehicle: no extra mobile data is used there.
- Values are as old as the logging interval of the GX device. `lastUpdate` holds the time, `online` turns `false` when the values are too old.
- Setup: enter the installation id (number in the address of the VRM page) and an access token (VRM: Preferences, Integrations, Access tokens). The token is stored encrypted.
- Messages by Telegram (off by default): battery at 20 %, at 10 % and no contact with a low battery. Each comes once and is armed again above 30 %.

Not affiliated with Victron Energy.

## Changelog

### 0.0.1 (2026-12-27)

- (Sven-83) initial release

## License

MIT License

Copyright (c) 2026 Sven-83
