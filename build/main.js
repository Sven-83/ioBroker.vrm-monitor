"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));
var utils = __toESM(require("@iobroker/adapter-core"));
var import_mqtt = require("mqtt");
var import_node_crypto = require("node:crypto");
var import_config = require("./lib/config");
var import_live = require("./lib/live");
var import_notifier = require("./lib/notifier");
var import_service = require("./lib/service");
var import_switcher = require("./lib/switcher");
var import_vrm_client = require("./lib/vrm-client");
const NOTIFY_TIMEOUT_MS = 15e3;
const NOTIFY_STATE = "info.notifications";
const MODE_STATE = "inverter.mode";
const LIVE_REQUEST = "live.request";
const LIVE_ACTIVE = "live.active";
const LIVE_MS = 3 * 6e4;
const LIVE_AFTER_SWITCH_MS = 10 * 6e4;
const PROBLEM_TEXT = {
  invalid: "only 1 (charger only), 2 (inverter only), 3 (on) and 4 (off) are possible",
  busy: "the previous command is still running",
  offline: "the installation is offline",
  login: "VRM refused the login or the token may not control the installation",
  network: "VRM is not reachable",
  noDevice: "the installation does not answer or has no inverter/charger",
  ambiguous: "there is more than one inverter/charger",
  locked: "the device does not allow changing the position",
  timeout: "no confirmation from the device, its position is unknown",
  aborted: "the adapter was stopped"
};
class VrmMonitor extends utils.Adapter {
  client;
  service;
  abort = new AbortController();
  live;
  switching = false;
  token = "";
  constructor(options = {}) {
    super({ ...options, name: "vrm-monitor" });
    this.on("ready", this.onReady.bind(this));
    this.on("stateChange", this.onStateChange.bind(this));
    this.on("message", this.onMessage.bind(this));
    this.on("unload", this.onUnload.bind(this));
  }
  async onReady() {
    await this.setState("info.connection", false, true);
    const config = (0, import_config.readConfig)(this.config);
    if ("problem" in config) {
      this.log.warn(config.problem);
      return;
    }
    const notifier = await this.startNotifier();
    this.client = new import_vrm_client.VrmClient(config.token, config.idSite);
    this.service = new import_service.VrmService(
      {
        ensureObject: async ({ id, obj }) => {
          if (id === MODE_STATE) {
            const write = this.config.controlEnabled === true;
            const common = { ...obj.common, write, role: write ? "level.mode" : "value" };
            await this.extendObject(id, { ...obj, common });
            return;
          }
          await this.extendObject(id, obj);
        },
        write: async (id, value) => {
          await this.setState(id, value, true);
        },
        knownStates: async () => Object.keys(await this.getStatesAsync("*")).map((id) => id.slice(this.namespace.length + 1)),
        schedule: (callback, ms) => void this.setTimeout(callback, ms),
        now: () => Date.now(),
        observe: async ({ values, lastUpdate }) => {
          const number = (id) => {
            const value = values.get(id);
            return typeof value === "number" ? value : void 0;
          };
          const shore = values.get("shore.connected");
          await (notifier == null ? void 0 : notifier.observe({
            soc: number("battery.soc"),
            power: number("battery.power"),
            timeToGo: number("battery.timeToGo"),
            shore: typeof shore === "boolean" ? shore : void 0,
            lastUpdate
          }));
        },
        info: (text) => this.log.info(text),
        warn: (text) => this.log.warn(text)
      },
      this.client,
      config
    );
    this.log.info(`Reading the installation every ${config.intervalMs / 6e4} minutes`);
    await this.service.start();
    this.token = config.token;
    await this.startLive(this.client, this.service);
    const allowed = this.config.controlEnabled === true;
    await this.setState("control.enabled", allowed, true);
    if (allowed) {
      await this.subscribeStatesAsync(MODE_STATE);
    }
  }
  onStateChange(id, state) {
    var _a;
    if (state && !state.ack && id === `${this.namespace}.${MODE_STATE}`) {
      void this.switchTo(state.val);
    } else if (state && !state.ack && state.val === true && id === `${this.namespace}.${LIVE_REQUEST}`) {
      (_a = this.live) == null ? void 0 : _a.request(LIVE_MS);
    }
  }
  async startLive(client, service) {
    await this.setState(LIVE_ACTIVE, false, true);
    this.live = new import_live.LiveReader({
      access: async () => ({ ...await client.getAccess(), token: this.token }),
      connect: (url, login) => this.connectBroker(url, login),
      values: (list) => {
        service.showLive(list).catch(() => this.log.debug("Live values could not be written"));
      },
      active: (on) => {
        this.setState(LIVE_ACTIVE, on, true).catch(() => void 0);
      },
      setTimer: (callback, ms) => this.setTimeout(callback, ms),
      clearTimer: (timer) => this.clearTimeout(timer),
      now: () => Date.now(),
      debug: (text) => this.log.debug(text)
    });
    await this.subscribeStatesAsync(LIVE_REQUEST);
  }
  connectBroker(url, login) {
    return (0, import_mqtt.connect)(url, {
      ...login,
      clientId: `iobroker_${(0, import_node_crypto.randomBytes)(6).toString("hex")}`,
      protocolVersion: 4,
      clean: true,
      // never send a command again later
      reconnectPeriod: 0,
      connectTimeout: 15e3
    });
  }
  /**
   * Command for the switch position; the state gets ack only with the position the device confirmed.
   *
   * @param value - Wanted position
   */
  async switchTo(value) {
    var _a;
    const { client, service } = this;
    if (!client || !service || this.config.controlEnabled !== true) {
      return;
    }
    const own = !this.switching;
    let problem = "";
    try {
      if (!own) {
        throw new import_switcher.SwitchError("busy");
      }
      this.switching = true;
      if (!service.isOnline) {
        throw new import_switcher.SwitchError("offline");
      }
      const mode = typeof value === "number" ? value : NaN;
      const access = { ...await client.getAccess(), token: this.token };
      const result = await (0, import_switcher.setMode)(
        mode,
        access,
        (url, login) => this.connectBroker(url, login),
        this.abort.signal
      );
      await service.confirmMode(mode);
      (_a = this.live) == null ? void 0 : _a.request(LIVE_AFTER_SWITCH_MS);
      this.log.info(`Switch position ${mode}: ${result === "switched" ? "confirmed" : "was already set"}`);
    } catch (error) {
      problem = error instanceof import_switcher.SwitchError ? error.problem : error instanceof import_vrm_client.VrmError && error.kind === "auth" ? "login" : error instanceof import_vrm_client.VrmError && error.kind === "aborted" ? "aborted" : "network";
    } finally {
      if (own) {
        this.switching = false;
      }
    }
    if (problem === "aborted") {
      return;
    }
    if (problem) {
      this.log.warn(`Switch position not changed: ${PROBLEM_TEXT[problem]}`);
    }
    try {
      await this.setState("control.error", problem, true);
      if (problem) {
        await service.restoreMode();
      }
    } catch {
    }
  }
  async isGerman() {
    var _a, _b;
    return ((_b = (_a = await this.getForeignObjectAsync("system.config")) == null ? void 0 : _a.common) == null ? void 0 : _b.language) === "de";
  }
  /** Messages, only if they are switched on */
  async startNotifier() {
    const { config } = this;
    if (config.notifyEnabled !== true) {
      return void 0;
    }
    const kinds = /* @__PURE__ */ new Set();
    for (const [on, kind] of [
      [config.notifyLow, "low"],
      [config.notifyCritical, "critical"],
      [config.notifyContact, "contact"]
    ]) {
      if (on !== false) {
        kinds.add(kind);
      }
    }
    const notifier = new import_notifier.Notifier(
      {
        send: (text) => this.notify(text, config.notifyInstance, config.notifyUsers),
        read: async () => {
          var _a;
          return (_a = await this.getStateAsync(NOTIFY_STATE)) == null ? void 0 : _a.val;
        },
        write: async (value) => {
          await this.setState(NOTIFY_STATE, value, true);
        },
        now: () => Date.now(),
        info: (text) => this.log.info(text),
        warn: (text) => this.log.warn(text)
      },
      { kinds, german: await this.isGerman() }
    );
    await notifier.start();
    return notifier;
  }
  /**
   * Sends a message, throws when it did not arrive.
   *
   * @param text - Message
   * @param instanceValue - Messenger instance
   * @param usersValue - Receivers
   */
  async notify(text, instanceValue, usersValue) {
    var _a;
    const instance = (0, import_notifier.notifyInstance)(instanceValue);
    if (!instance) {
      throw new Error("the instance for messages is not valid (example: telegram.0)");
    }
    if (!((_a = await this.getForeignStateAsync(`system.adapter.${instance}.alive`)) == null ? void 0 : _a.val)) {
      throw new Error(`${instance} is not running`);
    }
    const users = (0, import_notifier.notifyUsers)(usersValue);
    for (const user of users.length > 0 ? users : [void 0]) {
      const answer = await this.sendToAsync(instance, "send", user ? { text, user } : { text }, {
        timeout: NOTIFY_TIMEOUT_MS
      });
      if (answer && typeof answer === "object" && "error" in answer && answer.error) {
        throw new Error(`${instance}: ${typeof answer.error === "string" ? answer.error : "error"}`);
      }
      if (answer === 0) {
        throw new Error(`${instance} sent the message to nobody`);
      }
    }
  }
  /**
   * Button "send a test message" in the instance settings.
   *
   * @param obj - Message from the admin
   */
  onMessage(obj) {
    var _a;
    if ((obj == null ? void 0 : obj.command) !== "notifyTest" || !obj.callback) {
      return;
    }
    const data = (_a = obj.message) != null ? _a : {};
    void (async () => {
      try {
        const german = await this.isGerman();
        await this.notify(
          german ? "Wohnmobil: Testnachricht. Warnungen zum Akku kommen hier an." : "Camper: test message. Battery warnings arrive here.",
          data.instance,
          data.users
        );
        this.sendTo(obj.from, obj.command, { result: german ? "Gesendet" : "Sent" }, obj.callback);
      } catch (error) {
        this.sendTo(obj.from, obj.command, { error: error.message }, obj.callback);
      }
    })();
  }
  onUnload(callback) {
    var _a, _b, _c;
    try {
      this.abort.abort();
      (_a = this.live) == null ? void 0 : _a.stop();
      (_b = this.service) == null ? void 0 : _b.stop();
      (_c = this.client) == null ? void 0 : _c.stop();
    } finally {
      callback();
    }
  }
}
if (require.main !== module) {
  module.exports = (options) => new VrmMonitor(options);
} else {
  (() => new VrmMonitor())();
}
//# sourceMappingURL=main.js.map
