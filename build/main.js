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
var import_config = require("./lib/config");
var import_notifier = require("./lib/notifier");
var import_service = require("./lib/service");
var import_vrm_client = require("./lib/vrm-client");
const NOTIFY_TIMEOUT_MS = 15e3;
const NOTIFY_STATE = "info.notifications";
class VrmMonitor extends utils.Adapter {
  client;
  service;
  constructor(options = {}) {
    super({ ...options, name: "vrm-monitor" });
    this.on("ready", this.onReady.bind(this));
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
    var _a, _b;
    try {
      (_a = this.service) == null ? void 0 : _a.stop();
      (_b = this.client) == null ? void 0 : _b.stop();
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
