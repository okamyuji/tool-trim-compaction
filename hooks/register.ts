import type { EngineInterface, Register } from 'claude-code';
import { trimToolHistory } from './trim';

const KEEP_RECENT_MESSAGES = 6;
const MIN_REDUCTION = 0.25;
const COMPACT_AT_PERCENT = 60;

// 発言は原文のまま残るので、長い会話では消したあとも残りが増え続ける。残りがこの割合を超えるなら標準の要約に回す
const MAX_SHARE_AFTER_TRIM = 0.3;

const pct = (r: number) => `${Math.round(r * 100)}%`;

// 消したあとに context window のどれだけが残るかの見込み。内訳が得られなければ 0 を返し、消した会話で続ける
async function projectedShare($: EngineInterface, reduction: number): Promise<number> {
  const b = await $.session.usage({ breakdown: 'summary' }).then(
    (u) => u.context.breakdown,
    () => undefined
  );
  if (!b?.rawMaxTokens) return 0;
  const msgs = b.categories.find((c) => c.id === 'messages')?.tokens ?? 0;
  return (b.totalTokens - msgs * reduction) / b.rawMaxTokens;
}

export const register: Register = (on) => {
  let compacting = false;

  on('session.compact', async ($, e, next) => {
    if (e.trigger === 'precompute') return next(e);
    let out;
    try {
      out = trimToolHistory(e.messages, KEEP_RECENT_MESSAGES);
    } catch (error) {
      $.ui.log(`tool-trim: failed (${error instanceof Error ? error.message : String(error)}); standard summary`);
      return next(e);
    }
    if (out.reduction < MIN_REDUCTION) {
      $.ui.log(`tool-trim: ${pct(out.reduction)} reduction, below ${pct(MIN_REDUCTION)}; standard summary`);
      return next(e);
    }
    // usage は本体の会話の内訳なので、サブエージェントの要約には当てはめない
    const after = e.agentId ? 0 : await projectedShare($, out.reduction);
    if (after >= MAX_SHARE_AFTER_TRIM) {
      $.ui.log(`tool-trim: ${pct(after)} would remain, at or above ${pct(MAX_SHARE_AFTER_TRIM)}; standard summary`);
      return next(e);
    }
    const line = `tool-trim: dropped ${out.dropped} tool calls, ${pct(out.reduction)} reduction, kept ${out.messages.length}/${e.messages.length} messages`;
    $.ui.log(line);
    $.ui.toast(line, { timeoutMs: 15_000 });
    return { messages: out.messages };
  });

  // 標準の自動 compaction より早い 60% で切る。trim で済めば要約を作らないので費用はかからない。
  // trim のあとも30%以上残る見込みのときは標準の要約に回るので、その分は標準より早く費用がかかる。
  on('turn.complete', async ($, e, next) => {
    if (compacting) return next(e);
    try {
      const { context } = await $.session.usage();
      if ((context.percent ?? 0) >= COMPACT_AT_PERCENT) {
        compacting = true;
        await $.session.compact();
      }
    } catch (error) {
      $.ui.log(`tool-trim: auto-compact skipped (${error instanceof Error ? error.message : String(error)})`);
    } finally {
      compacting = false;
    }
    return next(e);
  });
};
