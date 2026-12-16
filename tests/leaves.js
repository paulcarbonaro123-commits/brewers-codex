/* Used by the audits: how many values of a hand-written entry are found again in the finished card. */
"use strict";
// every single value in the override files must be found again in the merged card
function leaves(ov, recd) {
  let n = 0; const lost = [];
  const idOf = { clauses: x => x.abIndex + "|" + (x.face || ""), techAndTraps: x => x.title, offers: x => x.kind + "|" + (x.src === undefined ? "" : x.src) + (x.tag || ""), wants: x => x.kind + "|" + (x.src === undefined ? "" : x.src) + (x.tag || ""), engines: x => x.id, archetypeLanes: x => x.laneId, pin: x => x.channel + x.name, avoid: x => x.name, turnPlan: x => x.step, modes: x => (x.src === undefined ? "" : x.src) + "|" + x.label }, flag = x => x.flag;
  const walk = (a, b, at) => { if (a === null || typeof a !== "object") { n++; if (JSON.stringify(a) !== JSON.stringify(b)) lost.push(at); return; }
    if (Array.isArray(a)) { const key = at.split(".").pop(), f = idOf[key] || (/survivalRisks|combatBlockers|tempoLag|resourceTaxes|extraHazards/.test(key) ? flag : null); a.forEach((x, i) => { if (f && x && x.remove === true) { n++; if (Array.isArray(b) && b.some(z => f(z) === f(x))) lost.push(at + "[" + f(x) + "] is still there"); return; }   // "remove" takes an automatic item out
      const y = !Array.isArray(b) ? undefined : f ? b.find(z => f(z) === f(x)) : b[i]; walk(x, y === undefined ? (typeof x === "object" ? {} : undefined) : y, at + "[" + (f ? f(x) : i) + "]"); }); return; }
    Object.keys(a).forEach(k => { if (k === "replaces" || (!at && (k === "oracleHash"))) return; walk(a[k], b ? b[k] : undefined, at ? at + "." + k : k); }); };
  walk(ov, recd, ""); return { n: n, lost: lost };
}
module.exports = leaves;
