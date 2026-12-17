# Userscripts

YouTube を少し快適にするユーザースクリプト集です。

## YouTube Comfortable YouTube

チャンネルごとに再生速度を記憶し、動画を開いたときに自動でその速度へ戻します。

- 初めて見るチャンネルは 2 倍速で再生
- ライブ配信は 1 倍速に固定し、保存済みの速度も上書きしない
- Shorts は 2 倍速で再生（チャンネル別設定は使用しません）
- SPA 遷移時は、動画 ID とチャンネル表示が一致するまで適用を待機
- 再生速度の保存先: `CY_PLAYBACKRATE_<channel>`（Tampermonkey / Violentmonkey のストレージ）

### インストール

https://github.com/hungcat/userscripts/raw/main/youtube.com_comfortable-youtube.user.js

Tampermonkey または Violentmonkey でインストールしてください。同期版 `GM_getValue` / `GM_setValue` を使用しているため、Greasemonkey 4 系では動作しません。

### 保存済み速度のリセット

ユーザースクリプトマネージャのメニューから **Reset saved playback speeds** を実行すると、保存済みの再生速度をすべて削除できます。

### デバッグ

ブラウザのコンソールから `window.CY.inspect()` を実行すると、現在ページの DOM 互換性レポートを確認できます。`window.__CY_DEBUG__ = true` を設定すると、互換性レポートがコンソールに出力されます。

### 開発

Node.js 20 以上で実行できます。

```sh
npm install
npm test
```

- `npm run lint`: ユーザースクリプトの構文チェック
- `npm test`: 構文チェックと、モック DOM を使った自動テスト
- `npm run test:e2e`: 実際の YouTube を Chrome で開いて検証する E2E テスト

通常の CI は `.github/workflows/ci.yml` で `npm test` を実行します。

#### 実ブラウザ E2E テスト

`.github/workflows/e2e.yml` により、毎日 00:00 UTC（日本時間 09:00）と手動実行（Actions の Workflow dispatch）で、実際の YouTube に対するテストを実行します。失敗時は `test-results/` にスクリーンショットとトレースが保存されます。

ローカルで実行する場合:

```sh
npm install
npm run test:e2e
```

- デフォルトではシステムの Chrome を使用します（`CY_E2E_CHANNEL` で変更可能）
- CI でも GitHub ランナーにインストール済みの Chrome を使用します
- テスト対象 URL は `CY_E2E_VIDEO_URL` / `CY_E2E_SHORTS_SOURCE_URL` / `CY_E2E_LIVE_URL` で上書き可能
- 実際の YouTube に接続するため、ネットワーク環境や広告・ログイン画面の影響を受けます
- YouTube のボット確認（「Sign in to confirm you're not a bot」）や consent 画面が表示された場合、そのテストは理由を表示してスキップします（GitHub Actions などのデータセンター IP で発生することがあります）
- Shorts は複数の候補を試し、地域制限などで再生できない動画は飛ばします（すべて再生できない場合は理由を表示してスキップ）
- 検証内容:
  - 通常動画: `#movie_player` / video / `ytd-watch-flexy[video-id]` / チャンネルリンク / `getVideoData()` / `setPlaybackRate()` などの DOM・API 契約、2倍速適用、保存とリロード後の復元
  - Shorts: アクティブな動画要素の選択、2倍速適用、チャンネル別保存を行わないこと
  - ライブ: ライブ判定、1倍速固定、`ratechange` で保存されないこと

## License

MIT
