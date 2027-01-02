'use strict';
// iPhone 版の会話表示。各エージェントの会話記録と端末の文字を、画面に出す形にする（副作用なし）。
// 記録の形はどれも非公開なので、読めない行や想定外の形は黙って飛ばす（何も残らなければ端末の文字を整えて出す）。
// 返す項目は { id, kind: 'user' | 'text' | 'tool', title, state: '' | 'running' | 'done' | 'failed', output, blocks }
(function (root) {
  const MAX_ITEMS = 150;
  const MAX_OUTPUT = 4000;

  const str = (v) => (typeof v === 'string' ? v : '');
  const oneLine = (s) => str(s).split('\n').map((l) => l.trim()).filter(Boolean).join(' ⏎ ').slice(0, 300);
  const clip = (s) => { const t = str(s).replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').replace(/\s+$/, ''); return t.length > MAX_OUTPUT ? `…\n${t.slice(-MAX_OUTPUT)}` : t; };
  const textOf = (content) => (typeof content === 'string' ? content
    : Array.isArray(content) ? content.map((b) => (typeof b?.text === 'string' ? b.text : '')).filter(Boolean).join('\n') : '');

  function records(log) {
    const list = [];
    for (const line of String(log || '').split('\n')) {
      try { const o = JSON.parse(line); if (o && typeof o === 'object') list.push(o); } catch {}
    }
    return list;
  }

  /* ---------- 返答の文章を、画面幅で折り返せる塊に分ける ---------- */
  // { type: 'p' | 'h' | 'li' | 'code', text, marker, depth }。表とコードは横に流すので、そのまま残す
  function blocks(markdown) {
    const out = [];
    let para = null, fence = null, table = null;
    const flush = () => {
      if (para) out.push(para);
      if (table) out.push({ type: 'code', text: table.join('\n'), marker: '', depth: 0 });
      para = table = null;
    };
    const push = (type, text, marker = '', depth = 0) => ({ type, text, marker, depth });
    for (const line of String(markdown || '').replace(/\r/g, '').split('\n')) {
      if (fence) {
        if (line.trim().startsWith(fence.mark)) { out.push(push('code', fence.lines.join('\n'))); fence = null; } else fence.lines.push(line);
        continue;
      }
      let m;
      if ((m = line.match(/^\s*(```+|~~~+)/))) { flush(); fence = { mark: m[1], lines: [] }; continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) {
        if (!table) flush();
        if (!/^[\s|:-]+$/.test(line)) (table ||= []).push(line.trim());
        continue;
      }
      if (table) flush();
      if (!line.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flush(); continue; }
      if ((m = line.match(/^\s*#{1,6}\s+(.*)$/))) { flush(); out.push(push('h', m[1])); continue; }
      if ((m = line.match(/^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/))) {
        flush();
        para = push('li', m[3], /\d/.test(m[2]) ? m[2] : '•', Math.min(3, Math.floor(m[1].length / 2)));
        continue;
      }
      if (para) para.text += `\n${line.trim()}`;
      else para = push('p', line.trim().replace(/^>\s?/, ''));
    }
    if (fence) out.push(push('code', fence.lines.join('\n')));
    flush();
    return out;
  }

  const user = (id, text) => ({ id, kind: 'user', title: '', state: '', output: '', blocks: [{ type: 'p', text, marker: '', depth: 0 }] });
  const answer = (id, text) => ({ id, kind: 'text', title: '', state: '', output: '', blocks: blocks(text) });
  const tool = (id, title, state = 'running', output = '') => ({ id, kind: 'tool', title: oneLine(title), state, output: clip(output), blocks: [] });

  /* ---------- Claude Code（DeepSeek も同じ形） ---------- */
  const VERB = { Read: '読む', Edit: '編集', Write: '書き込み', NotebookEdit: '編集', Grep: '検索', Glob: '検索', WebFetch: '取得', WebSearch: '検索', Task: '任せる', Agent: '任せる', Skill: '手順' };
  // 利用者の発話ではなく、Claude Code が記録に足したもの
  const NOT_PROMPT = /^(<(command-|local-command|system-reminder|task-notification|bash-|user-memory)|\[Request interrupted|Caveat:)/;
  function claude(log) {
    const items = [], open = new Map();
    const stop = () => { for (const t of open.values()) t.state = 'failed'; open.clear(); };
    records(log).forEach((o, n) => {
      if (o.isSidechain || o.isMeta || o.isCompactSummary || (o.type !== 'user' && o.type !== 'assistant')) return;
      const id = str(o.uuid) || `c${n}`, c = o.message?.content;
      const parts = typeof c === 'string' ? [{ type: 'text', text: c }] : Array.isArray(c) ? c : [];
      parts.forEach((b, i) => {
        if (b?.type === 'text' && str(b.text).trim()) {
          const text = b.text.trim();
          if (o.type === 'assistant') items.push(answer(`${id}-${i}`, text));
          else {
            // 次の指示や中断の後まで結果の無い呼び出しは、止められたもの
            if (text.startsWith('[Request interrupted') || !NOT_PROMPT.test(text)) stop();
            if (!NOT_PROMPT.test(text)) items.push(user(`${id}-${i}`, text));
          }
        } else if (b?.type === 'tool_use' && o.type === 'assistant' && b.id) {
          const input = b.input || {}, name = str(b.name);
          if (name === 'ExitPlanMode' && str(input.plan)) items.push(answer(`${id}-${i}-plan`, input.plan));
          const detail = str(input.command) || str(input.file_path) || str(input.pattern) || str(input.url) || str(input.query) || str(input.description) || str(input.prompt);
          const title = name === 'Bash' ? detail
            : name === 'ExitPlanMode' ? '計画の確認' : name === 'AskUserQuestion' ? `質問: ${str(input.questions?.[0]?.question)}`
              : [VERB[name] || name, detail].filter(Boolean).join(' ');
          const t = tool(b.id, title || name);
          items.push(t);
          open.set(b.id, t);
        } else if (b?.type === 'tool_result') {
          const t = open.get(b.tool_use_id);
          if (!t) return;
          t.state = b.is_error ? 'failed' : 'done';
          t.output = clip(textOf(b.content));
          open.delete(b.tool_use_id);
        }
      });
    });
    return items;
  }

  /* ---------- Codex ---------- */
  function codexItem(item) {
    const id = str(item.id), failed = item.status === 'failed' || item.status === 'declined' || !!item.error;
    const state = failed || (typeof item.exit_code === 'number' && item.exit_code !== 0) ? 'failed' : 'done';
    switch (item.type) {
      case 'UserMessage': { const text = textOf(item.content).trim(); return text ? user(id, text) : null; }
      case 'AgentMessage': { const text = textOf(item.content).trim(); return text ? answer(id, text) : null; }
      case 'CommandExecution': {
        const c = Array.isArray(item.command) ? item.command : [str(item.command)];
        return tool(id, /^-l?c$/.test(c[1]) ? c.slice(2).join(' ') : c.join(' '), state, str(item.aggregated_output));
      }
      case 'McpToolCall': return tool(id, `${str(item.server)}.${str(item.tool)}`, state, str(item.error?.message) || textOf(item.result?.content));
      case 'FileChange': return tool(id, `編集 ${Object.keys(item.changes || {}).join(' ')}`, state);
      case 'ImageView': return tool(id, `読む ${str(item.path).replace(/^file:\/\//, '')}`, state);
      case 'Extension': return item.query ? tool(id, `検索 ${str(item.query)}`, state) : null;
      default: return null;
    }
  }
  function codex(log) {
    const items = [], pending = new Map();
    records(log).forEach((o, n) => {
      const p = o.payload;
      if (!p) return;
      if (p.type === 'item_completed' && p.item) {
        const item = codexItem(p.item);
        if (item) items.push({ ...item, id: item.id || `x${n}` });
      } else if (p.type === 'custom_tool_call' || p.type === 'function_call') {
        const m = str(p.input || p.arguments).match(/\bcmd["']?\s*:\s*(["'`])((?:\\.|(?!\1)[^\\])*)\1/);
        pending.set(p.call_id, tool(str(p.call_id) || `x${n}`, m ? m[2] : str(p.name)));
      } else if (p.type === 'custom_tool_call_output' || p.type === 'function_call_output') {
        pending.delete(p.call_id);
      } else if (p.type === 'turn_aborted' || p.type === 'task_complete') {
        pending.clear();
      }
    });
    // 終わったコマンドは item_completed で出るので、結果がまだ無い呼び出しだけを「実行中」として足す
    return [...items, ...pending.values()];
  }

  /* ---------- Gemini（Antigravity CLI） ---------- */
  // 引数の値は JSON の文字列として入っている
  const arg = (v) => { try { const x = JSON.parse(v); return typeof x === 'string' ? x : str(v); } catch { return str(v); } };
  // 結果の頭に付く時刻の行を落とす
  const result = (s) => str(s).replace(/^(?:(?:Created|Completed) At: .*\n)+/, '');
  function gemini(log) {
    const items = [], waiting = [], bySteps = new Map();
    records(log).forEach((o, n) => {
      const id = `g${o.step_index ?? `x${n}`}`;
      if (o.type === 'USER_INPUT') {
        const text = (str(o.content).match(/<USER_REQUEST>\n?([\s\S]*?)\n?<\/USER_REQUEST>/)?.[1] ?? str(o.content)).trim();
        for (const t of waiting.splice(0)) t.state = 'failed';
        if (text) items.push(user(id, text));
      } else if (o.type === 'PLANNER_RESPONSE') {
        if (str(o.content).trim()) items.push(answer(id, o.content.trim()));
        (Array.isArray(o.tool_calls) ? o.tool_calls : []).forEach((c, i) => {
          const a = c?.args || {};
          const detail = arg(a.CommandLine) || arg(a.Path) || arg(a.query) || arg(a.toolSummary);
          const t = tool(`${id}-${i}`, c?.name === 'run_command' ? detail : [str(c?.name), detail].filter(Boolean).join(' '));
          items.push(t);
          waiting.push(t);
        });
      } else if (o.source === 'MODEL' && o.type === 'GENERIC') {
        // 呼び出しの順に結果が並ぶ。同じ step の行が後から来たら、実行中だったものの結果
        const t = bySteps.get(o.step_index) || waiting.shift();
        if (!t) return;
        bySteps.set(o.step_index, t);
        t.state = o.status === 'RUNNING' ? 'running' : o.status !== 'DONE' || o.exit_code ? 'failed' : 'done';
        t.output = clip(result(o.content) || str(o.error));
      }
    });
    return items;
  }

  /* ---------- 端末の文字を整える（記録を読めないとき） ---------- */
  const RULE = /^[\s─━═╌╍┄┅┈┉_╭╮╰╯┌┐└┘├┤-]{8,}$|^\s*[─━]{8,}.*[─━]\s*$/; // 後ろは名前の入った区切り線
  // 思考時間と、下部のショートカット案内
  const NOISE = [
    /^\s*[✻✽✶✳✢·*]\s.*(\(\d+[hms]|\bfor \d+[hms])/,
    /^\s*(Worked|Thought|Thinking) for \d+/i,
    /^\s*\? for shortcuts/,
    /(shift\+tab to cycle|esc to interrupt\)?\s*$|← for agents|bypass permissions on|accept edits on|plan mode on)/i,
  ];
  // 全角は2桁ぶん
  const width = (s) => [...s].reduce((n, ch) => n + (ch.codePointAt(0) >= 0x2e80 ? 2 : 1), 0);
  const STARTS = /^\s*([-*+•◦●○⏺⎿└│|>❯›$#✓✔✗×]|\d{1,3}[.)]\s)/;
  function tidy(screen) {
    const lines = String(screen || '').split('\n').map((l) => l.replace(/^\s*[│┃]\s?/, '').replace(/\s*[│┃]\s*$/, '').replace(/\s+$/, ''))
      .filter((l) => !RULE.test(l) && !NOISE.some((r) => r.test(l)) && !/^\s*[❯›>]\s*$/.test(l));
    // CLI が端末の幅で折り返した続きの行をつなぐ。いちばん長い行に近い長さの行の次だけを対象にする
    const full = Math.max(40, ...lines.map(width)) - 12;
    const out = [];
    let last = 0; // つなぐ前の、直前の行の幅
    for (const line of lines) {
      const prev = out.at(-1);
      if (prev && last >= full && /^ {2}\S/.test(line) && !STARTS.test(line)) {
        const next = line.trim();
        out[out.length - 1] += (/[\x21-\x7e]$/.test(prev) && /^[\x21-\x7e]/.test(next) ? ' ' : '') + next;
      } else if (line || prev) {
        out.push(line);
      }
      last = width(line);
    }
    while (out.length && !out.at(-1)) out.pop();
    return out.join('\n');
  }

  const READERS = { claude, codex, gemini };
  // section は「記録の種類の行 + 記録」。Claude の記録は、確認待ちの読み取りと同じもの（log）を使う
  function build(section, log, history) {
    const [kind, ...rest] = String(section).split('\n');
    const read = Object.hasOwn(READERS, kind) ? READERS[kind] : null;
    const items = read ? read(kind === 'claude' ? log : rest.join('\n')).slice(-MAX_ITEMS) : [];
    return { items, plain: items.length ? '' : tidy(history) };
  }

  const api = { build, blocks, tidy };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.tobanChat = api;
})(typeof window !== 'undefined' ? window : globalThis);
