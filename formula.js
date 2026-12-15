/* Used by audit_c3.js: a small stand-in for Google Sheets that can run the two formulas of the Sheet Link window, and nothing else.
 * It reads the formula as text, the way a spreadsheet does: strings with doubled quotes, &, =, missing arguments, {a; b}, open ranges such as D2:D,
 * and the functions ARRAYFORMULA, IF, HYPERLINK, ENCODEURL, LET and XLOOKUP. Anything else is an error.
 * tests/sheets_links.json holds what a real Google Sheet made of the same formulas, and the audit compares the two.
 */
"use strict";
// Google's ENCODEURL keeps A-Z a-z 0-9 - . _ ~ and writes every other character as %XX of its UTF-8 bytes. JavaScript's own function leaves ! ' ( ) * as they are.
const encodeUrl = s => encodeURIComponent(s).replace(/[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());

function read(text) {
  const tokens = [], re = /\s*(?:("(?:[^"]|"")*")|((?:[A-Za-z_]\w*!)?\$?[A-Z]{1,3}\$?\d*:\$?[A-Z]{1,3}\$?\d*(?!\w)|(?:[A-Za-z_]\w*!)?\$?[A-Z]{1,3}\$?\d+(?!\w))|(\d+(?:\.\d+)?)|([A-Za-z_]\w*)|([{}();,&=]))/y; let m, at = 0; if (text[0] !== "=") throw new Error("a formula starts with =");
  re.lastIndex = 1; while ((m = re.exec(text))) { at = re.lastIndex; tokens.push(m[1] !== undefined ? { t: "text", v: m[1].slice(1, -1).replace(/""/g, "\"") } : m[2] ? { t: "range", v: m[2] } : m[3] ? { t: "number", v: +m[3] } : m[4] ? { t: "name", v: m[4] } : { t: m[5] }); }
  if (text.slice(at).trim()) throw new Error("cannot read the formula at: " + text.slice(at, at + 30));
  let i = 0; const is = t => tokens[i] && tokens[i].t === t, need = t => { if (!is(t)) throw new Error("expected " + t + " at part " + i + " of the formula"); i++; };
  function one() {
    const k = tokens[i++]; if (!k) throw new Error("the formula ends too early");
    if (k.t === "text" || k.t === "number" || k.t === "range") return k;
    if (k.t === "(") { const e = same(); need(")"); return e; }
    if (k.t === "{") { const rows = [same()]; while (is(";")) { i++; rows.push(same()); } need("}"); return { t: "stack", rows: rows }; }
    if (k.t === "name" && is("(")) { i++; const args = []; if (!is(")")) for (;;) { args.push(is(",") || is(")") ? null : same()); if (is(",")) { i++; if (is(")")) args.push(null); } else break; } need(")"); return { t: "call", f: k.v.toUpperCase(), args: args }; }
    if (k.t === "name") return k; throw new Error("unexpected " + k.t);
  }
  function join() { let a = one(); while (is("&")) { i++; a = { t: "&", a: a, b: one() }; } return a; }
  function same() { let a = join(); while (is("=")) { i++; a = { t: "=", a: a, b: join() }; } return a; }
  const tree = same(); if (i < tokens.length) throw new Error("something is left over after the formula"); return tree;
}

const column = c => c.split("").reduce((n, l) => n * 26 + l.charCodeAt(0) - 64, 0) - 1, words = v => v === null || v === undefined ? "" : v && v.url !== undefined ? String(v.text) : v === true ? "TRUE" : v === false ? "FALSE" : String(v);
const equal = (a, b) => { const x = words(a), y = words(b); return x.toLowerCase() === y.toLowerCase(); };   // a blank cell equals "", and letters match in upper and lower case

// looking a name up in a whole column: the lower-case names of a tab are kept, because the audit types thousands of names into the same tab
const kept = new WeakMap(), find = (list, key, rows, name) => { let of = kept.get(rows); if (!of) kept.set(rows, of = {}); let map = of[name]; if (!map) { map = of[name] = new Map(); list.forEach((x, i) => { const w = x === null ? null : words(x).toLowerCase(); if (w !== null && !map.has(w)) map.set(w, i); }); } const at = map.get(words(key).toLowerCase()); return at === undefined ? -1 : at; };

/* sheets: { "Standard_Cards": [[A1, B1, ...], [A2, ...]], "Deck_Builder": [...] }   home: the tab that holds the formula */
function run(text, sheets, home) {
  const tree = read(text), lists = new Map();
  const range = v => { const m = /^(?:(\w+)!)?\$?([A-Z]+)\$?(\d*)(?::\$?([A-Z]+)\$?(\d*))?$/.exec(v), rows = sheets[m[1] || home]; if (!rows) throw new Error("there is no tab " + m[1]); const c = column(m[2]); if (!m[4]) { const r = rows[+m[3] - 1]; return r ? r[c] : null; } if (m[4] !== m[2]) throw new Error("only single columns here"); const list = lists.get(v) || rows.slice(m[3] ? m[3] - 1 : 0, m[5] ? +m[5] : undefined).map(r => r[c] === undefined ? null : r[c]); lists.set(v, list); return list; };
  // in array mode a list on either side makes the result a list, row by row
  const each = (args, f) => { const n = Math.max.apply(null, args.map(a => Array.isArray(a) ? a.length : 0)); if (!args.some(Array.isArray)) return f.apply(null, args); const out = new Array(n); for (let k = 0; k < n; k++) out[k] = f.apply(null, args.map(a => Array.isArray(a) ? a[k] : a)); return out; };
  function value(e, names, rows) {
    if (e === null) return null;
    const v = x => value(x, names, rows), lift = (args, f) => { if (!rows && args.some(Array.isArray)) throw new Error("a whole column outside ARRAYFORMULA"); return each(args, f); };
    if (e.t === "text" || e.t === "number") return e.v; if (e.t === "range") return range(e.v); if (e.t === "name") { if (!(e.v in names)) throw new Error("unknown name " + e.v); return names[e.v]; }
    if (e.t === "&") return lift([v(e.a), v(e.b)], (a, b) => words(a) + words(b)); if (e.t === "=") return lift([v(e.a), v(e.b)], equal); if (e.t === "stack") return [].concat.apply([], e.rows.map(x => { const y = v(x); return Array.isArray(y) ? y : [y]; }));
    const a = e.args;
    if (e.f === "ARRAYFORMULA") return value(a[0], names, true);
    if (e.f === "IF") { const c = v(a[0]); if (!Array.isArray(c)) return v(c ? a[1] : a[2] === undefined ? null : a[2]); return lift([c, v(a[1]), v(a[2])], (c2, x, y) => c2 ? x : y); }
    if (e.f === "ENCODEURL") return lift([v(a[0])], x => encodeUrl(words(x))); if (e.f === "HYPERLINK") return lift([v(a[0]), v(a[1])], (u, t) => ({ url: words(u), text: words(t) }));
    if (e.f === "LET") { const n = Object.assign({}, names); for (let k = 0; k + 1 < a.length; k += 2) n[a[k].v] = value(a[k + 1], n, rows); return value(a[a.length - 1], n, rows); }
    if (e.f === "XLOOKUP") { if (a[1].t !== "range") throw new Error("XLOOKUP needs a column"); const key = v(a[0]), from = v(a[1]), to = v(a[2]), at = find(from, key, sheets[(/^(\w+)!/.exec(a[1].v) || [0, home])[1]], a[1].v); return at >= 0 ? to[at] : a[3] === undefined ? { error: "#N/A" } : v(a[3]); }
    throw new Error("the stand-in does not know " + e.f);
  }
  return value(tree, {}, false);
}
module.exports = { run: run, read: read, encodeUrl: encodeUrl };
