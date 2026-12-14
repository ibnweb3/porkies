// Runs the 24 benchmark items through the LIVE path with SERV Graph Sharding: graph 1 proposes the sums,
// code does them, graph 2 gives the verdict. A dummy Reppo key is used on purpose, so no Reppo credits
// are spent. Needs GRAPH_SUMS and GRAPH_VERDICT in .env.
//
// Budget guard: OpenServ holds a flat $10.23 before every graph call, so the balance must stay at or
// above FLOOR. Cost per call is estimated from its token counts at GPT-5.4 Mini rates (an upper bound:
// some steps run on cheaper models). An item starts only if BALANCE - spent - MARGIN >= FLOOR.
// Results accumulate in out/graphpath.json; items already there are skipped, never paid for twice.
// Usage: BALANCE=10.76 node test/graphpath.ts
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadEnv, need } from "../src/env.ts";
import { handle } from "../src/live.ts";
loadEnv();
const LIMIT = Number(process.env.LIMIT ?? Infinity), BALANCE = Number(process.env.BALANCE), FLOOR = Number(process.env.FLOOR ?? 10.23), MARGIN = Number(process.env.MARGIN ?? 0.1);
if (!Number.isFinite(BALANCE)) throw new Error("Set BALANCE to the current credit balance in dollars");
const RATE = { in: 1.0, cached: 0.1, out: 6.0 }; // $ per million tokens, GPT-5.4 Mini
type Usage = { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } } | null;
const cost = (u: Usage) => { if (!u) return 0; const c = u.input_tokens_details?.cached_tokens ?? 0; return ((u.input_tokens ?? 0) - c) * RATE.in / 1e6 + c * RATE.cached / 1e6 + (u.output_tokens ?? 0) * RATE.out / 1e6; };

const OUT = new URL("../out/graphpath.json", import.meta.url);
const items = (JSON.parse(readFileSync(new URL("../data/items.json", import.meta.url), "utf8")) as { items: Array<{ id: string; label: string; claim: string; context: string }> }).items;
const single = new Map((JSON.parse(readFileSync(new URL("../out/livepath.json", import.meta.url), "utf8")) as { rows: Array<{ id: string; live: string | null }> }).rows.map((r) => [r.id, r.live]));
const prev = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as { rows: Array<Record<string, unknown>> }).rows : [];
const rows: Array<Record<string, unknown>> = prev.filter((r) => !r.error);
const done = new Set(rows.map((r) => r.id));
const env = { SERV_API_KEY: need("SERV_API_KEY"), GRAPH_SUMS: need("GRAPH_SUMS"), GRAPH_VERDICT: need("GRAPH_VERDICT"), REPPO_EVAL_KEY: "dummy-no-spend", LIMIT_IP: "9999", LIMIT_DAY: "9999" };

let spent = 0, ran = 0, stopped: string | null = null;
for (const it of items) {
  if (done.has(it.id)) continue;
  if (ran >= LIMIT) { stopped = `limit: ran ${ran}`; break; }
  ran++;
  if (BALANCE - spent - MARGIN < FLOOR) { stopped = `budget: estimated balance $${(BALANCE - spent).toFixed(3)}, next item needs up to $${MARGIN} above the $${FLOOR} hold`; break; }
  const res = await handle(new Request("http://x/api/check", { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": "graphpath-test" }, body: JSON.stringify({ claim: it.claim, evidence: it.context }) }), env as never);
  const j = (await res.json()) as { ok: boolean; error?: string; runs?: Array<{ graph: string; runId: string | null; ms: number; usage: Usage }>; calcs?: Array<{ expression: string; display: string }>; assessment?: { verdict: string } };
  const itemCost = (j.runs ?? []).reduce((s, r) => s + cost(r.usage), 0);
  spent += itemCost;
  const v = j.assessment?.verdict, want = it.label === "flawed" ? "not_supported" : "supported";
  rows.push({ id: it.id, label: it.label, graphs: v ?? null, single_call: single.get(it.id) ?? null, correct: v === want, est_cost_usd: Number(itemCost.toFixed(4)), runs: (j.runs ?? []).map((r) => ({ graph: r.graph, runId: r.runId, ms: r.ms, usage: r.usage })), n_calcs: j.calcs?.length ?? 0, calcs: (j.calcs ?? []).map((c) => `${c.expression} = ${c.display}`), error: j.error ?? null });
  console.log(it.id.padEnd(18), it.label.padEnd(7), String(v).padEnd(14), `$${itemCost.toFixed(4)}`, (j.runs ?? []).map((r) => `${r.graph} ${r.ms}ms`).join(", "), j.error ?? "");
  writeFileSync(OUT, JSON.stringify({ about: "Benchmark items through the live path on SERV Graph Sharding (graph 1 proposes sums, code computes them, graph 2 judges), Reppo not called. est_cost_usd = token counts at GPT-5.4 Mini rates (upper bound).", rows }, null, 1));
  if (j.error) { stopped = `error on ${it.id}: ${j.error}`; break; }
}
const ok = rows.filter((r) => !r.error), flawed = ok.filter((r) => r.label === "flawed"), sound = ok.filter((r) => r.label === "sound");
const ms = (g: string) => ok.flatMap((r) => (r.runs as Array<{ graph: string; ms: number }>).filter((x) => x.graph === g).map((x) => x.ms)).sort((a, b) => a - b);
const p50 = (a: number[]) => (a.length ? a[Math.floor(a.length / 2)]! : null);
const s = { items_done: ok.length, items_total: items.length, correct: ok.filter((r) => r.correct).length, flawed_caught: flawed.filter((r) => r.correct).length, flawed_n: flawed.length, sound_wrongly_flagged: sound.filter((r) => !r.correct).length, sound_n: sound.length, differs_from_single_call: ok.filter((r) => r.graphs !== r.single_call).length, est_cost_usd_total: Number(ok.reduce((a, r) => a + Number(r.est_cost_usd ?? 0), 0).toFixed(4)), p50_ms_sums: p50(ms("sums")), p50_ms_verdict: p50(ms("verdict")), spent_this_session_est: Number(spent.toFixed(4)), stopped };
console.log(JSON.stringify(s, null, 1));
writeFileSync(OUT, JSON.stringify({ about: "Benchmark items through the live path on SERV Graph Sharding (graph 1 proposes sums, code computes them, graph 2 judges), Reppo not called. est_cost_usd = token counts at GPT-5.4 Mini rates (upper bound).", summary: s, rows }, null, 1));
