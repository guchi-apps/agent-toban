'use strict';
// 追加できるエージェントの種類。起動コマンド（spec.js）と画面（renderer.js）の両方がここを読む。
// 新しい種類はこの表に足す。並び順がそのまま追加画面の並びになる
//   name    画面に出す名前
//   run     起動コマンド。{ id: 会話のID（無ければ null）, resume: 続きから開くか } を受け取る
//   resume  このPCで続きから開けるか
//   models  選べるモデル [指定する値, 表示名]。older は「前の世代」、alias は前の版で覚えた名前の読み替え、listedOnly は一覧に無い名前を使わない
//   efforts 選べるエフォート。effort はそれをコマンドの引数にする
//   log     Claude Code の会話ログを残すか（確認待ちのカードに中身を出す）。configDir は、ログのある設定フォルダ（ホームからの位置）
//   move    会話を作業フォルダごと別の端末へ移せるか（move.js）
//   api     Claude Code を別の会社のモデルにつなぐ設定
//   note    追加画面に出す注意。help はコマンドが見つからないときの案内（接続先で sh に渡すので ' と \ は使わない）
(function (root) {
  const same = (names) => names.map((n) => [n, n]);
  const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
  const claude = ({ id, resume }) => `claude${id ? ` ${resume ? '--resume' : '--session-id'} ${id}` : ''}`;

  const AGENTS = {
    claude: {
      name: 'Claude Code', run: claude, resume: true, log: true, move: true,
      // 表示と実際がずれないように世代まで指定する。新しい世代が出たらここに足す
      models: [['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-6', 'Opus 5.6'], ['claude-sonnet-5-6', 'Sonnet 5.6'], ['claude-haiku-5-5', 'Haiku 5.5']],
      older: [['claude-opus-5-5', 'Opus 5.5'], ['claude-sonnet-5-5', 'Sonnet 5.5']],
      alias: { fable: 'claude-fable-5-2', opus: 'claude-opus-5-6', sonnet: 'claude-sonnet-5-6', haiku: 'claude-haiku-5-5' },
      efforts: EFFORTS, effort: (e) => ` --effort ${e}`,
      help: 'Claude Code を入れてください: https://code.claude.com/docs/ja/setup',
    },
    codex: {
      name: 'Codex', run: ({ resume }) => `codex${resume ? ' resume' : ''}`, resume: true,
      models: same(['gpt-6.3-astra', 'gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-luna']),
      efforts: EFFORTS, effort: (e) => ` -c model_reasoning_effort=${e}`,
      help: 'Codex を入れてください: https://developers.openai.com/codex/cli',
    },
    // Gemini CLI は個人アカウントでの提供が終わったので、後継の Antigravity CLI（agy）で動かす。
    // モデルの名前が強さまで含むので、エフォートは別に選ばせない。選べる名前は agy models で分かる
    gemini: {
      name: 'Gemini', run: ({ resume }) => `agy${resume ? ' --continue' : ''}`, resume: true,
      models: [['neon', 'Neon', ['xhigh', 'high', 'medium', 'low']], ['carbon', 'Carbon', ['high', 'medium', 'low']], ['hydrogen', 'Hydrogen', ['xhigh', 'high', 'medium', 'low']]]
        .flatMap(([slug, name, levels]) => levels.map((l) => [`gemini-4-${slug}-${l}`, `Gemini 4 ${name}（${l}）`]))
        .concat(['xhigh', 'high', 'medium', 'low'].map((l) => [`gemini-helium-${l}`, `Gemini Helium（${l}）`])),
      listedOnly: true, efforts: [],
      help: 'Gemini は Antigravity CLI（agy）で動かします。入れてから、端末で agy を実行して Google にログインしてください: https://antigravity.google/docs/install/',
    },
    // DeepSeek が案内しているとおり、Claude Code の接続先を替えて動かす
    // https://api-docs.deepseek.com/quick_start/agent_integrations/claude_code
    deepseek: {
      name: 'DeepSeek', run: claude, resume: true, log: true, configDir: '.claude-deepseek',
      models: [['deepseek-flash', 'DeepSeek Flash'], ['deepseek-v4-pro', 'DeepSeek V4 Pro']], efforts: [],
      api: { key: 'DEEPSEEK_API_KEY', url: 'https://api.deepseek.com/anthropic', model: 'deepseek-flash', small: 'deepseek-flash', window: '786432' },
      note: '作業フォルダの内容は DeepSeek に送られます。動かす場所に、Claude Code と環境変数 DEEPSEEK_API_KEY が必要です。',
      help: 'DeepSeek は Claude Code を使って動かします。Claude Code を入れてください: https://code.claude.com/docs/ja/setup',
    },
    shell: { name: 'ターミナル' },
    custom: { name: 'その他' },
  };

  // 保存されたモデル名のうち、起動に使うもの。前の版の Gemini は一覧に無い名前も入力できたが、agy には通じない
  const usableModel = (agent, model) => {
    const a = AGENTS[agent];
    return !a?.listedOnly || a.models.some(([value]) => value === model) ? model || '' : '';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = { AGENTS, usableModel };
  else Object.assign(root, { AGENTS, usableModel });
})(typeof window !== 'undefined' ? window : globalThis);
