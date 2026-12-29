// App Store Connect API の操作。ios-testflight.yml から使う。Node 標準だけで動く。
//
//   node ios/scripts/asc-api.mjs prepare                     Bundle ID を登録し、アプリがあるか確かめる
//   node ios/scripts/asc-api.mjs uploaded --version V --build N   終了コード 0=上げ済み / 10=まだ
//   node ios/scripts/asc-api.mjs distribute --version V --build N 処理を待ち、内部テストグループへ配る
//
// 環境変数: ASC_KEY_ID・ASC_ISSUER_ID・ASC_KEY_P8（.p8 を base64 にした1行）
// キーの中身と JWT はログに出さない
import { createPrivateKey, sign } from 'node:crypto';
import { appendFileSync } from 'node:fs';

const BUNDLE_ID = 'com.gucchii.agenttoban';
const APP_NAME = 'Agent Pit';

const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

function token() {
  for (const k of ['ASC_KEY_ID', 'ASC_ISSUER_ID', 'ASC_KEY_P8']) {
    if (!process.env[k]) throw new Error(`${k} が未設定です`);
  }
  const iat = Math.floor(Date.now() / 1000);
  const data = `${b64({ alg: 'ES256', kid: process.env.ASC_KEY_ID, typ: 'JWT' })}.${b64({ iss: process.env.ASC_ISSUER_ID, iat, exp: iat + 600, aud: 'appstoreconnect-v1' })}`;
  const key = createPrivateKey(Buffer.from(process.env.ASC_KEY_P8, 'base64').toString('utf8'));
  return `${data}.${sign('sha256', Buffer.from(data), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url')}`;
}

async function request(method, path, body) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token()}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw Object.assign(new Error(`${method} ${path} が HTTP ${res.status}: ${text.slice(0, 400)}`), { status: res.status });
  return text ? JSON.parse(text) : {};
}

async function findApp() {
  const { data } = await request('GET', `/v1/apps?filter[bundleId]=${BUNDLE_ID}`);
  return data.find((a) => a.attributes.bundleId === BUNDLE_ID);
}

async function prepare() {
  const { data } = await request('GET', `/v1/bundleIds?filter[identifier]=${BUNDLE_ID}&limit=200`);
  let id = data.find((b) => b.attributes.identifier === BUNDLE_ID);
  if (!id) {
    id = (await request('POST', '/v1/bundleIds', { data: { type: 'bundleIds', attributes: { identifier: BUNDLE_ID, name: APP_NAME, platform: 'IOS' } } })).data;
    console.log(`Bundle ID ${BUNDLE_ID} を登録しました`);
  } else if (id.attributes.name !== APP_NAME) {
    // 改名前に登録した名前をそろえる。名前は配布に関係しないので、直せなくても続ける
    await request('PATCH', `/v1/bundleIds/${id.id}`, { data: { type: 'bundleIds', id: id.id, attributes: { name: APP_NAME } } })
      .then(() => console.log(`Bundle ID の登録名を ${APP_NAME} に直しました`))
      .catch((e) => console.log(`::warning::Bundle ID の登録名を直せませんでした: ${e.message}`));
  }
  // App ID の接頭辞は Team ID。署名の指定に使う
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `team=${id.attributes.seedId}\n`);
  // アプリの作成は API でできないので、人が App Store Connect の画面で行う
  if (!await findApp()) throw new Error(`App Store Connect にアプリがありません。「マイApp」で Bundle ID ${BUNDLE_ID} のアプリを作ってから、もう一度実行してください`);
}

async function findBuild(appId, version, build) {
  const { data } = await request('GET', `/v1/builds?filter[app]=${appId}&filter[version]=${build}&filter[preReleaseVersion.version]=${version}&limit=1`);
  return data[0];
}

async function waitFor(label, minutes, check) {
  const end = Date.now() + minutes * 60_000;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`${label}が${minutes}分たっても終わりません。時間をおいて再実行してください`);
    console.log(`待機中: ${label}`);
    await new Promise((r) => setTimeout(r, 30_000));
  }
}

async function distribute(version, build) {
  const app = await findApp();
  const found = await waitFor('ビルドの処理', 40, async () => {
    const b = await findBuild(app.id, version, build);
    const state = b?.attributes.processingState;
    if (state === 'FAILED' || state === 'INVALID') throw new Error(`ビルドの処理が ${state} で終わりました。同じ番号は上げ直せないので、原因を直してから「Run workflow」で新しく実行してください`);
    return state === 'VALID' && b;
  });
  const groups = (await request('GET', `/v1/apps/${app.id}/betaGroups?limit=200`)).data.filter((g) => g.attributes.isInternalGroup);
  if (!groups.length) throw new Error('内部テストグループがありません。TestFlight の画面で作り、自分をテスターに追加してから再実行してください');
  for (const g of groups) {
    if (g.attributes.hasAccessToAllBuilds) continue;
    // 409 は割り当て済み（再実行）
    await request('POST', `/v1/betaGroups/${g.id}/relationships/builds`, { data: [{ type: 'builds', id: found.id }] })
      .catch((e) => { if (e.status !== 409) throw e; });
  }
  await waitFor('内部テストでの利用開始', 15, async () => {
    const state = (await request('GET', `/v1/builds/${found.id}/buildBetaDetail`)).data.attributes.internalBuildState;
    if (['MISSING_EXPORT_COMPLIANCE', 'PROCESSING_EXCEPTION', 'EXPIRED'].includes(state)) throw new Error(`内部テストの状態が ${state} です。TestFlight の画面で確認してください`);
    return ['IN_BETA_TESTING', 'READY_FOR_BETA_TESTING'].includes(state);
  });
  console.log(`v${version} (build ${build}) を内部テストで使えるようになりました`);
}

const [command, ...rest] = process.argv.slice(2);
const opt = (name) => rest[rest.indexOf(`--${name}`) + 1];
try {
  if (command === 'prepare') await prepare();
  else if (command === 'distribute') await distribute(opt('version'), opt('build'));
  else if (command === 'uploaded') process.exitCode = await findBuild((await findApp()).id, opt('version'), opt('build')) ? 0 : 10;
  else throw new Error(`知らないコマンド: ${command}`);
} catch (e) {
  console.error(`::error::${e.message}`);
  process.exitCode = 1;
}
