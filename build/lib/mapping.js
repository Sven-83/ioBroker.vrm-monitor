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
var mapping_exports = {};
__export(mapping_exports, {
  activeAlarms: () => activeAlarms,
  mapDiagnostics: () => mapDiagnostics,
  mapNames: () => mapNames,
  mergeLive: () => mergeLive
});
module.exports = __toCommonJS(mapping_exports);
const LIVE_UNIT = { "/TimeToGo": "%s s", "/Dc/Battery/TimeToGo": "%s s" };
function mergeLive(records, live) {
  var _a;
  const devices = /* @__PURE__ */ new Map();
  for (const l of live) {
    devices.set(l.service, ((_a = devices.get(l.service)) != null ? _a : /* @__PURE__ */ new Set()).add(l.instance));
  }
  const used = /* @__PURE__ */ new Set();
  const merged = records.map((record) => {
    const line = toLine(record);
    const match = line && live.find(
      (l) => {
        var _a2;
        return l.service === line.service && l.path === line.path && (l.instance === line.instance || l.service !== "solarcharger" && ((_a2 = devices.get(l.service)) == null ? void 0 : _a2.size) === 1);
      }
    );
    if (!match) {
      return record;
    }
    used.add(match);
    return match.ts > line.ts ? toRecord(match, record) : record;
  });
  return [
    ...merged,
    ...live.filter((l) => !used.has(l) && l.service !== "solarcharger").map((l) => toRecord(l, { instance: l.instance }))
  ];
}
function toRecord(l, base) {
  var _a;
  return {
    ...base,
    dbusServiceType: l.service,
    dbusPath: l.path,
    rawValue: l.value,
    timestamp: l.ts / 1e3,
    formatWithUnit: (_a = LIVE_UNIT[l.path]) != null ? _a : base.formatWithUnit
  };
}
const STALE_MS = 24 * 36e5;
function toNumber(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : void 0;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const n = Number(value);
    return Number.isFinite(n) ? n : void 0;
  }
  return void 0;
}
const round = (value, digits) => Number(value.toFixed(digits));
function toLine(record) {
  var _a;
  if (typeof record !== "object" || record === null) {
    return void 0;
  }
  const r = record;
  const ts = toNumber(r.timestamp);
  if (typeof r.dbusServiceType !== "string" || typeof r.dbusPath !== "string" || !ts || ts < 0) {
    return void 0;
  }
  const format = typeof r.formatWithUnit === "string" ? r.formatWithUnit : "";
  return {
    service: r.dbusServiceType.replace(/^com\.victronenergy\./, ""),
    path: r.dbusPath.startsWith("/") ? r.dbusPath : `/${r.dbusPath}`,
    instance: Math.max(0, Math.round((_a = toNumber(r.instance)) != null ? _a : 0)),
    device: typeof r.Device === "string" ? r.Device : "",
    raw: r.rawValue,
    unit: format.replace(/%%/g, "\0").replace(/%[\d.]*[a-zA-Z]/, "").replace("\0", "%").trim(),
    ts: ts * 1e3
  };
}
const deviceKey = (device, instance) => `${device.trim().toLowerCase()}#${instance}`;
function mapNames(devices) {
  const names = /* @__PURE__ */ new Map();
  for (const device of devices) {
    const d = typeof device === "object" && device !== null ? device : {};
    const instance = toNumber(d.instance);
    if (typeof d.name === "string" && instance !== void 0 && typeof d.customName === "string") {
      const name = d.customName.trim();
      if (name) {
        names.set(deviceKey(d.name, instance), name);
      }
    }
  }
  return names;
}
function mapDiagnostics(records, names = /* @__PURE__ */ new Map()) {
  var _a, _b, _c, _d, _e, _f, _g, _h, _i, _j;
  const all = records.map(toLine).filter((l) => l !== void 0);
  const lastUpdate = all.reduce((max, l) => Math.max(max, l.ts), 0);
  const lines = all.filter((l) => l.ts >= lastUpdate - STALE_MS);
  const values = /* @__PURE__ */ new Map();
  const find = (service, path, instance) => lines.filter(
    (l) => l.service === service && l.path === path && (instance === void 0 || l.instance === instance)
  ).sort((a, b) => b.ts - a.ts)[0];
  const read = (service, path, instance) => {
    var _a2;
    return toNumber((_a2 = find(service, path, instance)) == null ? void 0 : _a2.raw);
  };
  const instances = (service) => [...new Set(lines.filter((l) => l.service === service).map((l) => l.instance))].sort((a, b) => a - b);
  const sum = (service, path) => {
    const list = instances(service).map((i) => read(service, path, i));
    const known = list.filter((v) => v !== void 0);
    return known.length ? known.reduce((a, b) => a + b, 0) : void 0;
  };
  const put = (id, value, digits) => {
    if (value !== void 0) {
      values.set(id, round(value, digits));
    }
  };
  const voltage = (_a = read("system", "/Dc/Battery/Voltage")) != null ? _a : read("battery", "/Dc/0/Voltage");
  const current = (_b = read("system", "/Dc/Battery/Current")) != null ? _b : read("battery", "/Dc/0/Current");
  put("battery.soc", (_c = read("system", "/Dc/Battery/Soc")) != null ? _c : read("battery", "/Soc"), 1);
  put("battery.voltage", voltage, 2);
  put("battery.current", current, 1);
  put(
    "battery.power",
    (_e = (_d = read("system", "/Dc/Battery/Power")) != null ? _d : read("battery", "/Dc/0/Power")) != null ? _e : voltage !== void 0 && current !== void 0 ? voltage * current : void 0,
    0
  );
  const ttg = (_f = find("battery", "/TimeToGo")) != null ? _f : find("system", "/Dc/Battery/TimeToGo");
  const ttgValue = toNumber(ttg == null ? void 0 : ttg.raw);
  put("battery.timeToGo", ttgValue !== void 0 && (ttg == null ? void 0 : ttg.unit) === "s" ? ttgValue / 3600 : ttgValue, 1);
  put("starter.voltage", read("battery", "/Dc/1/Voltage"), 2);
  put("solar.power", (_g = read("system", "/Dc/Pv/Power")) != null ? _g : sum("solarcharger", "/Yield/Power"), 0);
  put("solar.yieldToday", sum("solarcharger", "/History/Daily/0/Yield"), 2);
  put("load.dc", read("system", "/Dc/System/Power"), 0);
  const ac = [1, 2, 3].map((p) => read("system", `/Ac/Consumption/L${p}/Power`)).filter((v) => v !== void 0);
  put("load.ac", ac.length ? ac.reduce((a, b) => a + b, 0) : read("vebus", "/Ac/Out/L1/P"), 0);
  put("inverter.state", read("vebus", "/State"), 0);
  put("inverter.mode", read("vebus", "/Mode"), 0);
  put("shore.power", read("vebus", "/Ac/ActiveIn/L1/P"), 0);
  const connected = read("vebus", "/Ac/ActiveIn/Connected");
  const input = read("vebus", "/Ac/ActiveIn/ActiveInput");
  const source = read("system", "/Ac/ActiveIn/Source");
  const inputVoltage = read("vebus", "/Ac/ActiveIn/L1/V");
  if (connected !== void 0) {
    values.set("shore.connected", connected === 1);
  } else if (input !== void 0) {
    values.set("shore.connected", input === 0 || input === 1);
  } else if (source !== void 0) {
    values.set("shore.connected", source >= 1 && source <= 3);
  } else if (inputVoltage !== void 0) {
    values.set("shore.connected", inputVoltage > 100);
  }
  const nameOf = (service, instance) => {
    var _a2, _b2, _c2;
    const custom = (_a2 = find(service, "/CustomName", instance)) == null ? void 0 : _a2.raw;
    if (typeof custom === "string" && custom.trim()) {
      return custom.trim();
    }
    const device = (_b2 = lines.find((l) => l.service === service && l.instance === instance)) == null ? void 0 : _b2.device;
    return (_c2 = names.get(deviceKey(device != null ? device : "", instance))) != null ? _c2 : `${device || service} ${instance}`;
  };
  const tanks = [];
  for (const i of instances("tank")) {
    const level = read("tank", "/Level", i);
    if (level === void 0) {
      continue;
    }
    const id = `tanks.${i}`;
    const name = nameOf("tank", i);
    tanks.push({ id, name });
    values.set(`${id}.name`, name);
    put(`${id}.level`, level, 0);
    put(`${id}.type`, read("tank", "/FluidType", i), 0);
    const rest = find("tank", "/Remaining", i);
    const amount = toNumber(rest == null ? void 0 : rest.raw);
    put(`${id}.remaining`, amount !== void 0 && /^m(3|³)$/i.test((_h = rest == null ? void 0 : rest.unit) != null ? _h : "") ? amount * 1e3 : amount, 0);
  }
  const temperatures = [];
  for (const i of instances("temperature")) {
    const value = read("temperature", "/Temperature", i);
    if (value === void 0) {
      continue;
    }
    const id = `temperatures.${i}`;
    const name = nameOf("temperature", i);
    temperatures.push({ id, name });
    values.set(`${id}.name`, name);
    put(`${id}.temperature`, value, 1);
    put(`${id}.humidity`, read("temperature", "/Humidity", i), 0);
  }
  return { lastUpdate, values, modeAt: (_j = (_i = find("vebus", "/Mode")) == null ? void 0 : _i.ts) != null ? _j : 0, tanks, temperatures };
}
function activeAlarms(records) {
  const list = [];
  for (const record of records) {
    if (typeof record !== "object" || record === null) {
      continue;
    }
    const r = record;
    const started = toNumber(r.started);
    const active = r.isActive === void 0 ? !toNumber(r.cleared) : r.isActive === true || toNumber(r.isActive) === 1;
    if (active && started) {
      list.push({
        text: typeof r.description === "string" ? r.description : "",
        device: typeof r.device === "string" ? r.device : "",
        since: started * 1e3
      });
    }
  }
  return list;
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  activeAlarms,
  mapDiagnostics,
  mapNames,
  mergeLive
});
//# sourceMappingURL=mapping.js.map
