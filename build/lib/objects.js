"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);
var objects_exports = {};
__export(objects_exports, {
  BASE_OBJECTS: () => BASE_OBJECTS,
  INVERTER_STATES: () => INVERTER_STATES,
  objectsFor: () => objectsFor
});
module.exports = __toCommonJS(objects_exports);
const channel = (id, name) => ({
  id,
  obj: { type: "channel", common: { name }, native: {} }
});
function state(id, name, role, type, unit, states) {
  return {
    id,
    obj: {
      type: "state",
      common: {
        name,
        role,
        type,
        read: true,
        write: false,
        ...unit ? { unit } : {},
        ...states ? { states } : {}
      },
      native: {}
    }
  };
}
const INVERTER_STATES = {
  0: "Off",
  1: "Low power",
  2: "Fault",
  3: "Bulk",
  4: "Absorption",
  5: "Float",
  6: "Storage",
  7: "Equalize",
  8: "Passthru",
  9: "Inverting",
  10: "Power assist",
  11: "Power supply",
  252: "External control"
};
const MODES = { 1: "Charger only", 2: "Inverter only", 3: "On", 4: "Off" };
const FLUIDS = {
  0: "Fuel",
  1: "Fresh water",
  2: "Waste water",
  3: "Live well",
  4: "Oil",
  5: "Black water",
  6: "Gasoline",
  7: "Diesel",
  8: "LPG",
  9: "LNG",
  10: "Hydraulic oil",
  11: "Raw water"
};
const BASE_OBJECTS = [
  state("online", { en: "Installation sends data", de: "Anlage sendet Daten" }, "indicator.reachable", "boolean"),
  state("lastUpdate", { en: "Time of the newest value", de: "Zeitpunkt des neuesten Werts" }, "date", "number"),
  state("sensors", { en: "Tanks and temperature sensors", de: "Tanks und Temperaturf\xFChler" }, "json", "string"),
  channel("control", { en: "Switching", de: "Schalten" }),
  state("control.enabled", { en: "Switching is allowed", de: "Schalten ist erlaubt" }, "indicator", "boolean"),
  state(
    "control.error",
    {
      en: "Why the last command failed (empty = done)",
      de: "Warum der letzte Befehl scheiterte (leer = ausgef\xFChrt)"
    },
    "text",
    "string"
  ),
  channel("live", { en: "Live values", de: "Live-Werte" }),
  {
    id: "live.request",
    obj: {
      type: "state",
      common: {
        name: { en: "Show live values for 3 minutes", de: "F\xFCr 3 Minuten Live-Werte holen" },
        role: "button",
        type: "boolean",
        read: false,
        write: true
      },
      native: {}
    }
  },
  state("live.active", { en: "Values are live", de: "Werte sind live" }, "indicator", "boolean"),
  channel("alarms", { en: "Alarms", de: "Alarme" }),
  state("alarms.active", { en: "Active alarms", de: "Aktive Alarme" }, "value", "number"),
  state("alarms.list", { en: "Active alarms (list)", de: "Aktive Alarme (Liste)" }, "json", "string")
];
const CHANNELS = {
  battery: { en: "Battery", de: "Batterie" },
  starter: { en: "Starter battery", de: "Starterbatterie" },
  solar: { en: "Solar", de: "Solar" },
  load: { en: "Consumption", de: "Verbrauch" },
  inverter: { en: "Inverter/charger", de: "Wechselrichter/Ladeger\xE4t" },
  shore: { en: "Shore power", de: "Landstrom" }
};
const FIXED = [
  state("battery.soc", { en: "State of charge", de: "Ladestand" }, "value.battery", "number", "%"),
  state("battery.voltage", { en: "Voltage", de: "Spannung" }, "value.voltage", "number", "V"),
  state("battery.current", { en: "Current (+ = charging)", de: "Strom (+ = laden)" }, "value.current", "number", "A"),
  state("battery.power", { en: "Power (+ = charging)", de: "Leistung (+ = laden)" }, "value.power", "number", "W"),
  state("battery.timeToGo", { en: "Time to go", de: "Restlaufzeit" }, "value.interval", "number", "h"),
  state("starter.voltage", { en: "Voltage", de: "Spannung" }, "value.voltage", "number", "V"),
  state("solar.power", { en: "Power", de: "Leistung" }, "value.power", "number", "W"),
  state("solar.yieldToday", { en: "Yield today", de: "Ertrag heute" }, "value.energy", "number", "kWh"),
  state("load.dc", { en: "12 V consumption", de: "Verbrauch 12 V" }, "value.power", "number", "W"),
  state("load.ac", { en: "230 V consumption", de: "Verbrauch 230 V" }, "value.power", "number", "W"),
  state("inverter.state", { en: "State", de: "Zustand" }, "value", "number", void 0, INVERTER_STATES),
  state("inverter.mode", { en: "Switch position", de: "Schalterstellung" }, "value", "number", void 0, MODES),
  state("shore.connected", { en: "Connected", de: "Angeschlossen" }, "indicator.connected", "boolean"),
  state("shore.power", { en: "Power", de: "Leistung" }, "value.power", "number", "W")
];
const SENSOR = {
  name: (id) => state(id, { en: "Name", de: "Name" }, "info.name", "string"),
  level: (id) => state(id, { en: "Level", de: "F\xFCllstand" }, "value.fill", "number", "%"),
  remaining: (id) => state(id, { en: "Content", de: "Inhalt" }, "value", "number", "l"),
  type: (id) => state(id, { en: "Content type", de: "Art" }, "value", "number", void 0, FLUIDS),
  temperature: (id) => state(id, { en: "Temperature", de: "Temperatur" }, "value.temperature", "number", "\xB0C"),
  humidity: (id) => state(id, { en: "Humidity", de: "Luftfeuchtigkeit" }, "value.humidity", "number", "%")
};
const fixedById = new Map(FIXED.map((d) => [d.id, d]));
function objectsFor(id, sensorName) {
  const parts = id.split(".");
  const fixed = fixedById.get(id);
  if (fixed) {
    return [channel(parts[0], CHANNELS[parts[0]]), fixed];
  }
  const make = SENSOR[parts[2]];
  if (parts.length !== 3 || !make) {
    return [];
  }
  const folder = parts[0] === "tanks" ? { en: "Tanks", de: "Tanks" } : { en: "Temperatures", de: "Temperaturen" };
  return [
    { id: parts[0], obj: { type: "folder", common: { name: folder }, native: {} } },
    channel(`${parts[0]}.${parts[1]}`, sensorName != null ? sensorName : parts[1]),
    make(id)
  ];
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BASE_OBJECTS,
  INVERTER_STATES,
  objectsFor
});
//# sourceMappingURL=objects.js.map
