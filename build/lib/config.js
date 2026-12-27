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
var config_exports = {};
__export(config_exports, {
  readConfig: () => readConfig
});
module.exports = __toCommonJS(config_exports);
function clamp(value, min, max, fallback) {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
}
function readConfig(native) {
  const token = (typeof native.token === "string" ? native.token : "").trim().replace(/^Token\s+/i, "");
  const idSite = (typeof native.idSite === "string" || typeof native.idSite === "number" ? String(native.idSite) : "").trim();
  if (!token || !idSite) {
    return { problem: "Enter the VRM installation id and an access token in the instance settings" };
  }
  if (!/^[\x21-\x7e]+$/.test(token)) {
    return { problem: "The access token contains characters that are not allowed, please enter it again" };
  }
  if (!/^\d{1,12}$/.test(idSite)) {
    return { problem: "The installation id must be a number (see the address of the VRM page)" };
  }
  return {
    token,
    idSite,
    intervalMs: clamp(native.interval, 2, 60, 5) * 6e4,
    offlineAfterMs: clamp(native.offlineAfter, 10, 1440, 45) * 6e4
  };
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  readConfig
});
//# sourceMappingURL=config.js.map
