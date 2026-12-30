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
var service_exports = {};
__export(service_exports, {
  VrmService: () => VrmService
});
module.exports = __toCommonJS(service_exports);
var import_mapping = require("./mapping");
var import_objects = require("./objects");
var import_vrm_client = require("./vrm-client");
const MAX_WAIT_MS = 60 * 6e4;
const NAMES_MS = 60 * 6e4;
const MODE_MARGIN_MS = 6e4;
class VrmService {
  /**
   * @param host - Adapter
   * @param client - VRM client
   * @param config - Settings
   */
  constructor(host, client, config) {
    this.host = host;
    this.client = client;
    this.config = config;
  }
  created = /* @__PURE__ */ new Set();
  written = /* @__PURE__ */ new Map();
  failures = 0;
  lastProblem = "";
  stopped = false;
  lastUpdate = 0;
  names = /* @__PURE__ */ new Map();
  namesAt = 0;
  switched;
  online = false;
  records = [];
  live = /* @__PURE__ */ new Map();
  queue = Promise.resolve();
  /** Creates the fixed objects and starts polling */
  async start() {
    for (const definition of import_objects.BASE_OBJECTS) {
      await this.ensure(definition);
    }
    for (const id of await this.host.knownStates()) {
      this.written.set(id, void 0);
    }
    await this.poll();
  }
  /** The installation sends data */
  get isOnline() {
    return this.online;
  }
  /**
   * Position confirmed by the device; VRM itself follows only minutes later.
   *
   * @param mode - Position
   */
  async confirmMode(mode) {
    this.switched = { mode, at: this.host.now() };
    this.written.delete("inverter.mode");
    await this.set("inverter.mode", mode);
  }
  /**
   * New live values. They only refresh the display: messages and alarms stay with the normal requests.
   *
   * @param list - Values from the device
   */
  async showLive(list) {
    for (const l of list) {
      this.live.set(`${l.service}${l.path}#${l.instance}`, l);
    }
    if (this.records.length && !this.stopped) {
      await this.exclusive(() => this.show());
    }
  }
  /**
   * Requests and live values must not write at the same time, an old value could win
   *
   * @param task - Writes the values
   */
  exclusive(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => void 0);
    return run;
  }
  /** Writes the known position again after a command that failed */
  async restoreMode() {
    const known = this.written.get("inverter.mode");
    if (known !== void 0 && !this.stopped) {
      await this.host.write("inverter.mode", known);
    }
  }
  /** Ends polling */
  stop() {
    this.stopped = true;
  }
  /** One request with everything that follows; never throws */
  async poll() {
    if (this.stopped) {
      return;
    }
    let wait = this.config.intervalMs;
    try {
      await this.update();
      if (this.failures) {
        this.host.info("VRM answers again");
      }
      this.failures = 0;
      this.lastProblem = "";
    } catch (error) {
      if (this.stopped || error instanceof import_vrm_client.VrmError && error.kind === "aborted") {
        return;
      }
      wait = await this.failed(error);
    }
    if (!this.stopped) {
      this.host.schedule(() => void this.poll(), wait);
    }
  }
  async failed(error) {
    var _a, _b;
    this.failures++;
    const known = error instanceof import_vrm_client.VrmError ? error : void 0;
    const problem = (_a = known == null ? void 0 : known.message) != null ? _a : `Unexpected problem: ${error instanceof Error ? error.message : "unknown"}`;
    if (problem !== this.lastProblem) {
      this.host.warn(problem);
      this.lastProblem = problem;
    }
    try {
      await this.set("info.connection", false);
      await this.updateOnline();
    } catch {
    }
    const backoff = (known == null ? void 0 : known.kind) === "auth" ? MAX_WAIT_MS : Math.min(MAX_WAIT_MS, this.config.intervalMs * 2 ** Math.min(this.failures - 1, 6));
    return Math.max(backoff, (_b = known == null ? void 0 : known.retryAfterMs) != null ? _b : 0);
  }
  async update() {
    var _a, _b;
    const records = await this.client.getDiagnostics();
    await this.updateNames();
    this.records = records;
    const snapshot = await this.exclusive(() => this.show());
    await ((_b = (_a = this.host).observe) == null ? void 0 : _b.call(_a, snapshot));
    const alarms = (0, import_mapping.activeAlarms)(await this.client.getAlarmLog());
    await this.set("alarms.active", alarms.length);
    await this.set("alarms.list", JSON.stringify(alarms));
    await this.set("info.connection", true);
  }
  /** Writes the newest known values */
  async show() {
    const snapshot = (0, import_mapping.mapDiagnostics)((0, import_mapping.mergeLive)(this.records, [...this.live.values()]), this.names);
    if (!snapshot.lastUpdate) {
      throw new import_vrm_client.VrmError("response", "VRM has no values for this installation");
    }
    this.lastUpdate = snapshot.lastUpdate;
    if (this.switched) {
      if (snapshot.modeAt > this.switched.at + MODE_MARGIN_MS) {
        this.switched = void 0;
      } else {
        snapshot.values.set("inverter.mode", this.switched.mode);
      }
    }
    const names = new Map([...snapshot.tanks, ...snapshot.temperatures].map((s) => [s.id, s.name]));
    for (const [id, value] of snapshot.values) {
      for (const definition of (0, import_objects.objectsFor)(id, names.get(id.split(".").slice(0, 2).join(".")))) {
        await this.ensure(definition);
      }
      await this.set(id, value);
    }
    for (const id of this.written.keys()) {
      if ((0, import_objects.objectsFor)(id).length && !snapshot.values.has(id)) {
        await this.set(id, null);
      }
    }
    await this.set(
      "sensors",
      JSON.stringify({
        tanks: snapshot.tanks.map((s) => s.id),
        temperatures: snapshot.temperatures.map((s) => s.id)
      })
    );
    await this.set("lastUpdate", snapshot.lastUpdate);
    await this.updateOnline();
    return snapshot;
  }
  /** The values do not depend on the names: a failure is ignored and tried again next time */
  async updateNames() {
    if (this.namesAt && this.host.now() - this.namesAt < NAMES_MS) {
      return;
    }
    try {
      this.names = (0, import_mapping.mapNames)(await this.client.getDevices());
      this.namesAt = this.host.now();
    } catch (error) {
      if (error instanceof import_vrm_client.VrmError && error.kind === "aborted") {
        throw error;
      }
    }
  }
  async updateOnline() {
    if (this.lastUpdate) {
      this.online = this.host.now() - this.lastUpdate <= this.config.offlineAfterMs;
      await this.set("online", this.online);
    }
  }
  async ensure(definition) {
    if (!this.created.has(definition.id)) {
      await this.host.ensureObject(definition);
      this.created.add(definition.id);
    }
  }
  async set(id, value) {
    if (this.stopped || this.written.has(id) && this.written.get(id) === value) {
      return;
    }
    await this.host.write(id, value);
    this.written.set(id, value);
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  VrmService
});
//# sourceMappingURL=service.js.map
