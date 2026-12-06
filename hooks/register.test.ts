import { describe, expect, test } from 'claude-code/testing';
import type { SessionMessage, SessionUsage } from 'claude-code';

const user = (text: string): SessionMessage => ({ role: 'user', text, toolUses: [] });
const call = (id: string): SessionMessage => ({
  role: 'assistant',
  text: '',
  toolUses: [{ tool_use_id: id, tool: 'Read', input: { file_path: 'x'.repeat(200) } }],
});
const result = (id: string): SessionMessage => ({
  role: 'user',
  text: '',
  toolUses: [],
  toolResults: [{ tool_use_id: id, text: 'r'.repeat(2000), isError: false }],
});

// 古いツール呼び出しが大半を占める会話。trim で文字数が9割ほど減る
const messages = [user('依頼'), ...['a', 'b', 'c'].flatMap((id) => [call(id), result(id)]), ...Array.from({ length: 6 }, (_, i) => user(`最近${i}`))];

// /context の内訳。used は使用中の合計、msgs はそのうちメッセージの分。register が読む項目だけを持つ。
// エンジンと同じく、breakdown を求めた呼び出しにだけ内訳を返す。window は rawMaxTokens と違う値にしておく
const usage = (used: number, msgs: number, rawMaxTokens = 1000) => (_: unknown, args?: { breakdown?: string }) => ({
  value: ({
    context: {
      window: 2000,
      tokens: used,
      breakdown: args?.breakdown && {
        totalTokens: used,
        rawMaxTokens,
        categories: [
          { id: 'system_prompt', kind: 'used', tokens: used - msgs },
          { id: 'messages', kind: 'used', tokens: msgs },
          { id: 'free_space', kind: 'free', tokens: 1000 - used },
        ],
      },
    },
  } as unknown as SessionUsage),
});

// ログと通知は、試験では受け取って捨てる
const quiet = (on: (event: string, hook: () => unknown) => void) => {
  on('ui.log', () => ({ value: undefined }));
  on('ui.toast', () => ({ value: undefined }));
};

describe('session.compact', () => {
  test('消したあとも30%以上残る見込みなら、標準の要約に回す', async ($, on) => {
    quiet(on);
    // 固定の分が350、メッセージが250。9割消しても 350 + 25 = 375 で37%残る
    on('session.usage', usage(600, 250));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out).toEqual({ skip: 'standard summary' });
  });

  test('消したあとの残りが30%未満の見込みなら、消した会話で続ける', async ($, on) => {
    quiet(on);
    // 固定の分が100、メッセージが500。9割消すと 100 + 50 前後で15%ほど
    on('session.usage', usage(600, 500));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out.messages?.length).toBeLessThan(messages.length);
  });

  test('内訳が得られなければ、消した会話で続ける', async ($, on) => {
    quiet(on);
    on('session.usage', () => ({ value: { context: { window: 1000 } } as unknown as SessionUsage }));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out.messages?.length).toBeLessThan(messages.length);
  });

  test('使用量を読めなくても、消した会話で続ける', async ($, on) => {
    quiet(on);
    on('session.usage', () => {
      throw new Error('no session bound');
    });
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out.messages?.length).toBeLessThan(messages.length);
  });

  test('残る発言が長ければ、その分も見込みに入れる', async ($, on) => {
    quiet(on);
    // 直近の発言が長く、trim で消えるのは文字数の6割ほど。固定の分250 + メッセージ200の4割で、33%ほど残る
    const long = [...messages.slice(0, -6), ...Array.from({ length: 6 }, (_, i) => user(`最近${i}`.padEnd(700, 'z')))];
    on('session.usage', usage(450, 200));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages: long });
    expect(out).toEqual({ skip: 'standard summary' });
  });

  test('サブエージェントの要約には本体の内訳を当てはめず、消した会話で続ける', async ($, on) => {
    quiet(on);
    on('session.usage', usage(600, 250));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', agentId: 'sub-1', messages });
    expect(out.messages?.length).toBeLessThan(messages.length);
  });

  test('context window の大きさが0の内訳は読めないものとして、消した会話で続ける', async ($, on) => {
    quiet(on);
    on('session.usage', usage(600, 250, 0));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out.messages?.length).toBeLessThan(messages.length);
  });

  test('precompute では消さず、使用量も読まない', async ($, on) => {
    quiet(on);
    let read = 0;
    on('session.usage', () => {
      read++;
      return usage(600, 500)(undefined, { breakdown: 'summary' });
    });
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'precompute', messages });
    expect(out).toEqual({ skip: 'standard summary' });
    expect(read).toBe(0);
  });

  test('ちょうど30%残る見込みなら、標準の要約に回す', async ($, on) => {
    quiet(on);
    // 固定の分が300、メッセージが0。消しても300で、ちょうど30%
    on('session.usage', usage(300, 0));
    on('session.compact', () => ({ skip: 'standard summary' }));
    const out = await $.session.compact({ trigger: 'auto', messages });
    expect(out).toEqual({ skip: 'standard summary' });
  });
});
