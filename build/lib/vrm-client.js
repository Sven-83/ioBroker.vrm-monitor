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
var vrm_client_exports = {};
__export(vrm_client_exports, {
  VrmClient: () => VrmClient,
  VrmError: () => VrmError,
  parseRetryAfter: () => parseRetryAfter
});
module.exports = __toCommonJS(vrm_client_exports);
const BASE_URL = "https://vrmapi.victronenergy.com/v2";
const TIMEOUT_MS = 2e4;
const MAX_BYTES = 5e6;
const PAGE_SIZE = 1e3;
const MAX_PAGES = 5;
class VrmError extends Error {
  /**
   * @param kind - Kind of failure
   * @param message - Text for the log (without secrets)
   * @param retryAfterMs - Waiting time asked for by the server
   */
  constructor(kind, message, retryAfterMs) {
    super(message);
    this.kind = kind;
    this.retryAfterMs = retryAfterMs;
    this.name = "VrmError";
  }
}
function parseRetryAfter(value, now) {
  if (!value) {
    return void 0;
  }
  const ms = /^\d+$/.test(value.trim()) ? Number(value) * 1e3 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : void 0;
}
function isObject(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
class VrmClient {
  /**
   * @param token - Access token
   * @param idSite - Installation id
   * @param fetchFn - fetch
   */
  constructor(token, idSite, fetchFn = (url, init) => fetch(url, init)) {
    this.token = token;
    this.idSite = idSite;
    this.fetchFn = fetchFn;
  }
  abort = new AbortController();
  /** Cancels running requests */
  stop() {
    this.abort.abort();
  }
  /** All current values of the installation */
  async getDiagnostics() {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const body = await this.get(`diagnostics?count=${PAGE_SIZE}&page=${page}`);
      if (body.success !== true || !Array.isArray(body.records)) {
        throw new VrmError("response", "VRM answered without values");
      }
      all.push(...body.records);
      const total = Number(body.num_records);
      if (body.records.length < PAGE_SIZE || Number.isFinite(total) && all.length >= total) {
        break;
      }
    }
    return all;
  }
  /** Device list, has the names given by the user */
  async getDevices() {
    const body = await this.get("system-overview");
    if (body.success !== true || !isObject(body.records) || !Array.isArray(body.records.devices)) {
      throw new VrmError("response", "VRM answered without a device list");
    }
    return body.records.devices;
  }
  /** User name and portal id for the MQTT broker; the e-mail address is only kept in memory */
  async getAccess() {
    const me = await this.request("users/me");
    const user = isObject(me.user) ? me.user : {};
    const idUser = String(user.id);
    if (typeof user.email !== "string" || !user.email || !/^\d+$/.test(idUser)) {
      throw new VrmError("response", "VRM answered without the user");
    }
    const body = await this.request(`users/${idUser}/installations?idSite=${this.idSite}`);
    const site = (Array.isArray(body.records) ? body.records : []).filter(isObject).find((s) => String(s.idSite) === this.idSite);
    if (typeof (site == null ? void 0 : site.identifier) !== "string" || !/^[0-9a-z]{6,32}$/i.test(site.identifier)) {
      throw new VrmError("response", "VRM answered without the portal id of the installation");
    }
    return { user: user.email, portalId: site.identifier };
  }
  /** Newest entries of the alarm log, active ones come first */
  async getAlarmLog() {
    const body = await this.get("alarm-log?page=1&count=50");
    if (body.success !== true) {
      if (body.error_code === "no_results_found") {
        return [];
      }
      throw new VrmError("response", "VRM answered without an alarm log");
    }
    if (!Array.isArray(body.records)) {
      throw new VrmError("response", "VRM answered without an alarm log");
    }
    return body.records;
  }
  get(path) {
    return this.request(`installations/${this.idSite}/${path}`);
  }
  async request(path) {
    const signal = AbortSignal.any([this.abort.signal, AbortSignal.timeout(TIMEOUT_MS)]);
    let status;
    let text;
    let retryAfter;
    try {
      const response = await this.fetchFn(`${BASE_URL}/${path}`, {
        method: "GET",
        headers: { "x-authorization": `Token ${this.token}`, accept: "application/json" },
        // never carry the token to another address
        redirect: "error",
        signal
      });
      status = response.status;
      retryAfter = response.headers.get("retry-after");
      text = await response.text();
    } catch {
      if (this.abort.signal.aborted) {
        throw new VrmError("aborted", "Request cancelled");
      }
      throw new VrmError("network", signal.aborted ? "VRM did not answer in time" : "VRM is not reachable");
    }
    if (status === 401 || status === 403) {
      throw new VrmError("auth", `VRM refused the access token or the installation id (HTTP ${status})`);
    }
    if (status === 429) {
      throw new VrmError("rate", "Too many requests to VRM", parseRetryAfter(retryAfter, Date.now()));
    }
    if (status >= 500) {
      throw new VrmError("network", `VRM has a problem (HTTP ${status})`);
    }
    let body;
    if (text.length <= MAX_BYTES) {
      try {
        body = JSON.parse(text);
      } catch {
      }
    }
    if (!isObject(body)) {
      throw new VrmError("response", `VRM sent an unreadable answer (HTTP ${status})`);
    }
    if (status !== 200 && body.error_code !== "no_results_found") {
      throw new VrmError("response", `VRM refused the request (HTTP ${status})`);
    }
    return body;
  }
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  VrmClient,
  VrmError,
  parseRetryAfter
});
//# sourceMappingURL=vrm-client.js.map
