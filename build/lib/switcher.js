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
var switcher_exports = {};
__export(switcher_exports, {
  MODES: () => MODES,
  SwitchError: () => SwitchError,
  brokerUrl: () => brokerUrl,
  setMode: () => setMode,
  valueOf: () => valueOf
});
module.exports = __toCommonJS(switcher_exports);
const MODES = [1, 2, 3, 4];
class SwitchError extends Error {
  /**
   * @param problem - Reason
   */
  constructor(problem) {
    super(problem);
    this.problem = problem;
    this.name = "SwitchError";
  }
}
const TIMES = { find: 25e3, settle: 1500, confirm: 2e4 };
function brokerUrl(portalId) {
  const sum = [...portalId.toLowerCase().trim()].reduce((n, c) => n + c.charCodeAt(0), 0);
  return `wss://webmqtt${sum % 128}.victronenergy.com:443/mqtt`;
}
function valueOf(payload) {
  var _a;
  try {
    return (_a = JSON.parse(Buffer.from(payload).toString("utf8"))) == null ? void 0 : _a.value;
  } catch {
    return void 0;
  }
}
function setMode(mode, access, connect, signal, times = TIMES) {
  return new Promise((resolve, reject) => {
    if (!MODES.includes(mode)) {
      reject(new SwitchError("invalid"));
      return;
    }
    if (signal.aborted) {
      reject(new SwitchError("aborted"));
      return;
    }
    const id = access.portalId;
    const modes = /* @__PURE__ */ new Map();
    const locked = /* @__PURE__ */ new Set();
    let sentTo;
    let done = false;
    let timer;
    let settle;
    const cleanup = [];
    const connection = connect(brokerUrl(id), { username: access.user, password: `Token ${access.token}` });
    const finish = (result) => {
      if (done) {
        return;
      }
      done = true;
      clearTimeout(timer);
      clearTimeout(settle);
      cleanup.forEach((f) => f());
      connection.end(true);
      if (result === "switched" || result === "unchanged") {
        resolve(result);
      } else {
        reject(new SwitchError(result));
      }
    };
    const onAbort = () => finish("aborted");
    timer = setTimeout(() => finish(modes.size ? "timeout" : "noDevice"), times.find);
    signal.addEventListener("abort", onAbort);
    cleanup.push(() => signal.removeEventListener("abort", onAbort));
    const command = () => {
      if (done || sentTo !== void 0) {
        return;
      }
      const [instance, ...others] = modes.keys();
      if (others.length) {
        finish("ambiguous");
      } else if (modes.get(instance) === mode) {
        finish("unchanged");
      } else if (locked.has(instance)) {
        finish("locked");
      } else {
        sentTo = instance;
        clearTimeout(timer);
        timer = setTimeout(() => finish("timeout"), times.confirm);
        connection.publish(`W/${id}/vebus/${instance}/Mode`, JSON.stringify({ value: mode }), {
          qos: 0,
          retain: false
        });
      }
    };
    connection.on("error", (error) => {
      finish(error.code === 4 || error.code === 5 ? "login" : "network");
    });
    connection.on("close", () => finish("network"));
    connection.on("connect", () => {
      connection.subscribe([`N/${id}/vebus/+/Mode`, `N/${id}/vebus/+/ModeIsAdjustable`], (error) => {
        if (error) {
          finish("network");
        } else if (!done) {
          connection.publish(`R/${id}/keepalive`, "", { qos: 0, retain: false });
        }
      });
    });
    connection.on("message", (topic, payload) => {
      const [kind, portal, service, instance, path, ...more] = topic.split("/");
      if (done || kind !== "N" || portal !== id || service !== "vebus" || !/^\d+$/.test(instance) || more.length) {
        return;
      }
      const value = valueOf(payload);
      if (path === "ModeIsAdjustable") {
        if (value === 0) {
          locked.add(instance);
        } else {
          locked.delete(instance);
        }
      } else if (path === "Mode" && typeof value === "number") {
        modes.set(instance, value);
        if (sentTo === instance && value === mode) {
          finish("switched");
        } else if (sentTo === void 0 && !settle) {
          settle = setTimeout(command, times.settle);
        }
      }
    });
  });
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  MODES,
  SwitchError,
  brokerUrl,
  setMode,
  valueOf
});
//# sourceMappingURL=switcher.js.map
