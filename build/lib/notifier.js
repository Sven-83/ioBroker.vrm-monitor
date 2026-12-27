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
var notifier_exports = {};
__export(notifier_exports, {
  CHARGING_W: () => CHARGING_W,
  CONTACT_LOST_MS: () => CONTACT_LOST_MS,
  CRITICAL_SOC: () => CRITICAL_SOC,
  LOW_SOC: () => LOW_SOC,
  Notifier: () => Notifier,
  REARM_SOC: () => REARM_SOC,
  notifyInstance: () => notifyInstance,
  notifyUsers: () => notifyUsers,
  parseMemory: () => parseMemory,
  remainingText: () => remainingText
});
module.exports = __toCommonJS(notifier_exports);
const LOW_SOC = 20;
const CRITICAL_SOC = 10;
const REARM_SOC = 30;
const CHARGING_W = 10;
const CONTACT_LOST_MS = 2 * 36e5;
function remainingText(hours, german) {
  if (hours === void 0 || !(hours > 0) || hours > 240) {
    return "";
  }
  const days = Math.round(hours / 24);
  if (hours >= 36) {
    return german ? ` Reicht noch etwa ${days} Tage.` : ` Lasts about ${days} days.`;
  }
  const h = Math.max(1, Math.round(hours));
  return german ? ` Reicht noch etwa ${h} ${h === 1 ? "Stunde" : "Stunden"}.` : ` Lasts about ${h} ${h === 1 ? "hour" : "hours"}.`;
}
function parseMemory(value) {
  try {
    const m = JSON.parse(typeof value === "string" ? value : "{}");
    return { stage: (m == null ? void 0 : m.stage) === 1 || (m == null ? void 0 : m.stage) === 2 ? m.stage : 0, contact: (m == null ? void 0 : m.contact) === true };
  } catch {
    return { stage: 0, contact: false };
  }
}
class Notifier {
  /**
   * @param host - Adapter
   * @param options - Settings
   * @param options.kinds - Messages that are switched on
   * @param options.german - Language
   */
  constructor(host, options) {
    this.host = host;
    this.options = options;
  }
  memory = { stage: 0, contact: false };
  lastProblem = "";
  /** Loads what has already been sent */
  async start() {
    this.memory = parseMemory(await this.host.read());
  }
  /**
   * Looks at new values; never throws.
   *
   * @param view - Values
   */
  async observe(view) {
    const before = JSON.stringify(this.memory);
    const next = { ...this.memory };
    try {
      await this.decide(view, next);
      this.lastProblem = "";
    } catch (error) {
      const problem = error instanceof Error ? error.message : "unknown problem";
      if (problem !== this.lastProblem) {
        this.host.warn(`Message not sent: ${problem}`);
        this.lastProblem = problem;
      }
      return;
    }
    this.memory = next;
    const after = JSON.stringify(next);
    if (after !== before) {
      try {
        await this.host.write(after);
      } catch {
      }
    }
  }
  async decide(view, next) {
    var _a;
    const { soc } = view;
    const de = this.options.german;
    if (this.host.now() - view.lastUpdate >= CONTACT_LOST_MS) {
      if (soc !== void 0 && soc < REARM_SOC && !next.contact) {
        await this.send(
          "contact",
          de ? `\u{1F4F5} Wohnmobil: kein Kontakt mehr. Der Akku war zuletzt bei ${Math.round(soc)} %.` : `\u{1F4F5} Camper: no contact any more. The battery was at ${Math.round(soc)} %.`
        );
        next.contact = true;
      }
      return;
    }
    next.contact = false;
    if (soc === void 0) {
      return;
    }
    if (soc > REARM_SOC) {
      next.stage = 0;
      return;
    }
    const stage = soc <= CRITICAL_SOC ? 2 : soc <= LOW_SOC ? 1 : 0;
    if (stage <= next.stage || ((_a = view.power) != null ? _a : 0) >= CHARGING_W) {
      return;
    }
    const shore = view.shore === false ? de ? " Kein Landstrom." : " No shore power." : "";
    const rest = remainingText(view.timeToGo, de);
    const percent = Math.round(soc);
    if (stage === 2) {
      await this.send(
        "critical",
        de ? `\u{1F6A8} Wohnmobil: Akku fast leer, nur noch ${percent} %.${shore}${rest} Bitte bald laden.` : `\u{1F6A8} Camper: battery almost empty, only ${percent} % left.${shore}${rest} Please charge soon.`
      );
    } else {
      await this.send(
        "low",
        de ? `\u{1F50B} Wohnmobil: Akku bei ${percent} %.${shore}${rest}` : `\u{1F50B} Camper: battery at ${percent} %.${shore}${rest}`
      );
    }
    next.stage = stage;
  }
  async send(kind, text) {
    if (this.options.kinds.has(kind)) {
      await this.host.send(text);
      this.host.info(`Message sent: ${kind}`);
    }
  }
}
function notifyInstance(value) {
  const instance = typeof value === "string" ? value.trim().replace(/^system\.adapter\./, "") : "";
  if (!instance) {
    return "telegram.0";
  }
  return /^[a-z0-9][a-z0-9_-]*\.\d{1,3}$/.test(instance) ? instance : void 0;
}
function notifyUsers(value) {
  return [
    ...new Set(
      (typeof value === "string" ? value : "").split(",").map((user) => user.trim()).filter(Boolean)
    )
  ];
}
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  CHARGING_W,
  CONTACT_LOST_MS,
  CRITICAL_SOC,
  LOW_SOC,
  Notifier,
  REARM_SOC,
  notifyInstance,
  notifyUsers,
  parseMemory,
  remainingText
});
//# sourceMappingURL=notifier.js.map
