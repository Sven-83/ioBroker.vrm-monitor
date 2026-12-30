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
var live_exports = {};
__export(live_exports, {
  LIVE_PATHS: () => LIVE_PATHS,
  LiveReader: () => LiveReader
});
module.exports = __toCommonJS(live_exports);
var import_switcher = require("./switcher");
const LIVE_PATHS = {
  system: [
    "/Dc/Battery/Soc",
    "/Dc/Battery/Voltage",
    "/Dc/Battery/Current",
    "/Dc/Battery/Power",
    "/Dc/Battery/TimeToGo",
    "/Dc/Pv/Power",
    "/Dc/System/Power",
    "/Ac/ActiveIn/Source",
    "/Ac/Consumption/L1/Power",
    "/Ac/Consumption/L2/Power",
    "/Ac/Consumption/L3/Power"
  ],
  battery: ["/Soc", "/Dc/0/Voltage", "/Dc/0/Current", "/Dc/0/Power", "/Dc/1/Voltage", "/TimeToGo"],
  vebus: [
    "/State",
    "/Mode",
    "/Ac/ActiveIn/Connected",
    "/Ac/ActiveIn/ActiveInput",
    "/Ac/ActiveIn/L1/P",
    "/Ac/ActiveIn/L1/V",
    "/Ac/Out/L1/P"
  ],
  solarcharger: ["/Yield/Power", "/History/Daily/0/Yield"]
};
const KEEPALIVE_MS = 3e4;
const COLLECT_MS = 2e3;
const SILENT_MS = 45e3;
const RETRY_MS = [5e3, 15e3, 45e3];
class LiveReader {
  /** @param host - Functions of the adapter */
  constructor(host) {
    this.host = host;
  }
  until = 0;
  running = false;
  stopped = false;
  shown = false;
  failures = 0;
  connection;
  pending = /* @__PURE__ */ new Map();
  timers = /* @__PURE__ */ new Map();
  /**
   * Asks for live values; a longer request that is already running stays.
   *
   * @param ms - Duration from now
   */
  request(ms) {
    if (this.stopped) {
      return;
    }
    this.until = Math.max(this.until, this.host.now() + ms);
    this.timer("end", () => this.finish(), this.until - this.host.now());
    if (!this.running) {
      this.running = true;
      this.failures = 0;
      void this.open();
    }
  }
  /** Ends with the adapter */
  stop() {
    this.stopped = true;
    this.disconnect();
    this.clear("end");
    this.running = false;
  }
  timer(name, callback, ms) {
    this.clear(name);
    this.timers.set(
      name,
      this.host.setTimer(() => {
        this.timers.delete(name);
        callback();
      }, ms)
    );
  }
  clear(name) {
    if (this.timers.has(name)) {
      this.host.clearTimer(this.timers.get(name));
      this.timers.delete(name);
    }
  }
  show(on) {
    if (this.shown !== on) {
      this.shown = on;
      this.host.active(on);
    }
  }
  disconnect() {
    const { connection } = this;
    this.connection = void 0;
    for (const name of ["keepalive", "collect", "silent", "retry"]) {
      this.clear(name);
    }
    this.pending.clear();
    connection == null ? void 0 : connection.end(true);
  }
  finish() {
    this.flush();
    this.disconnect();
    this.clear("end");
    this.until = 0;
    this.running = false;
    this.show(false);
  }
  failed(reason, final = false) {
    this.host.debug(`Live values: ${reason}`);
    this.disconnect();
    this.show(false);
    const wait = RETRY_MS[this.failures++];
    if (final || wait === void 0 || this.host.now() + wait >= this.until) {
      this.finish();
    } else {
      this.timer("retry", () => void this.open(), wait);
    }
  }
  async open() {
    let access;
    try {
      access = await this.host.access();
    } catch {
      if (this.running && !this.stopped) {
        this.failed("no login data");
      }
      return;
    }
    if (!this.running || this.stopped || this.connection) {
      return;
    }
    const id = access.portalId;
    const connection = this.host.connect((0, import_switcher.brokerUrl)(id), {
      username: access.user,
      password: `Token ${access.token}`
    });
    this.connection = connection;
    const mine = () => this.connection === connection;
    const silent = () => this.timer("silent", () => this.failed("the installation does not answer"), SILENT_MS);
    silent();
    connection.on("error", (error) => {
      if (mine()) {
        const refused = error.code === 4 || error.code === 5;
        this.failed(refused ? "login refused" : "connection problem", refused);
      }
    });
    connection.on("close", () => {
      if (mine()) {
        this.failed("connection closed");
      }
    });
    connection.on("connect", () => {
      if (!mine()) {
        return;
      }
      const topics = Object.entries(LIVE_PATHS).flatMap(
        ([service, paths]) => paths.map((path) => `N/${id}/${service}/+${path}`)
      );
      connection.subscribe(topics, (error) => {
        if (!mine()) {
          return;
        }
        if (error) {
          this.failed("subscription refused");
          return;
        }
        const ask = (payload) => {
          connection.publish(`R/${id}/keepalive`, payload, { qos: 0, retain: false });
          this.timer(
            "keepalive",
            () => ask(JSON.stringify({ "keepalive-options": ["suppress-republish"] })),
            KEEPALIVE_MS
          );
        };
        ask("");
      });
    });
    connection.on("message", (topic, payload) => {
      const [kind, portal, service, instance, ...rest] = topic.split("/");
      const path = `/${rest.join("/")}`;
      const value = (0, import_switcher.valueOf)(payload);
      if (!mine() || kind !== "N" || portal !== id || !Object.hasOwn(LIVE_PATHS, service) || !LIVE_PATHS[service].includes(path) || !/^\d{1,9}$/.test(instance) || !(value === null || typeof value === "number" && Number.isFinite(value))) {
        return;
      }
      silent();
      this.failures = 0;
      this.pending.set(`${service}${path}#${instance}`, {
        service,
        path,
        instance: Number(instance),
        value,
        ts: this.host.now()
      });
      if (!this.timers.has("collect")) {
        this.timer("collect", () => this.flush(), COLLECT_MS);
      }
    });
  }
  flush() {
    if (this.pending.size) {
      const list = [...this.pending.values()];
      this.pending.clear();
      this.host.values(list);
      this.show(true);
    }
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  LIVE_PATHS,
  LiveReader
});
//# sourceMappingURL=live.js.map
