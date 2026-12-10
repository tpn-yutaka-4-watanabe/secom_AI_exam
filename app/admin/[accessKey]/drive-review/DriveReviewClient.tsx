"use client";

import Link from "next/link";
import { FormEvent, useEffect, useRef, useState } from "react";
import type { DriveReview, DriveReviewInput } from "@/lib/drive-review-contract";
import { sampleFrames } from "@/lib/video-sampling";
import styles from "./drive-review.module.css";

type Configuration = {
  configured: boolean;
  model: string | null;
  provider: string;
  maxSeconds: number;
  maxFrames: number;
  sample: { id: string; title: string; url: string; sourceUrl: string; author: string; license: string; licenseUrl: string; note: string; previewStartSeconds?: number };
};
type Media = { url: string; filename: string; durationSeconds: number; source: "sample" | "upload" };
type Phase = "idle" | "authenticating" | "sampling" | "analyzing" | "loading";
const statusLabels = { observed_ok: "確認できた", issue: "要確認の動作", not_observable: "判定不可", not_applicable: "該当場面なし" };

function time(seconds: number) {
  if (!Number.isFinite(seconds)) return "--:--";
  const value = Math.max(0, seconds);
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${(value % 60).toFixed(1).padStart(4, "0")}`;
}

export function DriveReviewClient({ accessKey }: { accessKey: string }) {
  const [password, setPassword] = useState("");
  const [configuration, setConfiguration] = useState<Configuration | null>(null);
  const [road, setRoad] = useState<Media | null>(null);
  const [cabin, setCabin] = useState<Media | null>(null);
  const [title, setTitle] = useState("運転映像の検証");
  const [start, setStart] = useState(0);
  const [end, setEnd] = useState(20);
  const [offset, setOffset] = useState(0);
  const [consent, setConsent] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<DriveReview | null>(null);
  const [reviewMedia, setReviewMedia] = useState<{ roadUrl: string; cabinUrl: string | null } | null>(null);
  const [receipt, setReceipt] = useState("");
  const roadVideo = useRef<HTMLVideoElement>(null);
  const cabinVideo = useRef<HTMLVideoElement>(null);
  const controller = useRef<AbortController | null>(null);
  const objectUrls = useRef(new Set<string>());
  const busy = phase !== "idle";
  const maxSeconds = configuration?.maxSeconds || 20;

  useEffect(() => {
    const urls = objectUrls.current;
    return () => { controller.current?.abort(); urls.forEach(url => URL.revokeObjectURL(url)); };
  }, []);

  function headers() {
    return { "x-admin-path": accessKey, "x-admin-password": password, "Content-Type": "application/json" };
  }

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); setPhase("authenticating"); setError("");
    try {
      const response = await fetch("/api/admin/drive-review", { headers: headers(), cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "管理者認証に失敗しました。");
      setConfiguration(payload as Configuration);
    } catch (e) { setError(e instanceof Error ? e.message : "接続できませんでした。"); }
    finally { setPhase("idle"); }
  }

  function replaceMedia(view: "road" | "cabin", value: Media | null) {
    const old = view === "road" ? road : cabin;
    if (old && value && old.url === value.url) value = { ...value, durationSeconds: old.durationSeconds };
    if (old && objectUrls.current.has(old.url)) { URL.revokeObjectURL(old.url); objectUrls.current.delete(old.url); }
    if (view === "road") {
      const first = value?.source === "sample" ? configuration?.sample.previewStartSeconds || 0 : 0;
      setRoad(value); setStart(first); setEnd(value?.durationSeconds ? Math.min(value.durationSeconds, first + maxSeconds) : first + maxSeconds);
    }
    else setCabin(value);
    setReview(null); setReviewMedia(null); setConsent(false); setError(""); setMessage("");
  }

  function selectFile(view: "road" | "cabin", file: File | undefined) {
    if (!file) return;
    if (!/\.(mp4|webm|ogv|ogg)$/i.test(file.name)) { setError("MP4・WebM・OGV形式の動画を選んでください。"); return; }
    if (file.size > 500 * 1024 * 1024) { setError("試作では500MB以下の動画を選んでください。"); return; }
    const url = URL.createObjectURL(file); objectUrls.current.add(url);
    replaceMedia(view, { url, filename: file.name, durationSeconds: 0, source: "upload" });
  }

  function loadedMetadata(view: "road" | "cabin", duration: number) {
    if (!Number.isFinite(duration) || duration <= 0) { setError("動画の長さを取得できません。別の形式で保存した動画をお試しください。"); return; }
    if (view === "road") {
      const first = road?.source === "sample" ? configuration?.sample.previewStartSeconds || 0 : 0;
      setRoad(current => current ? { ...current, durationSeconds: duration } : current); setStart(first); setEnd(Math.min(duration, first + maxSeconds));
    }
    else setCabin(current => current ? { ...current, durationSeconds: duration } : current);
  }

  function selectionError() {
    if (!road || road.durationSeconds <= 0) return "前方映像を選び、読み込み完了をお待ちください。";
    if (![start, end, offset].every(Number.isFinite) || start < 0 || end <= start) return "解析開始・終了時刻を確認してください。";
    if (end - start < 2 - 0.01) return "解析区間は2秒以上で指定してください。";
    if (end > road.durationSeconds + 0.01) return "終了時刻が前方映像の長さを超えています。";
    if (end - start > maxSeconds + 0.01) return `1回の解析は最大${maxSeconds}秒です。`;
    if (cabin && (cabin.durationSeconds <= 0 || start + offset < 0 || end + offset > cabin.durationSeconds + 0.01)) return "指定区間に対応する車内映像がありません。車内映像の同期ずれを調整してください。";
    return "";
  }

  async function analyze(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const invalid = selectionError();
    if (busy || invalid || !road || !roadVideo.current || !configuration?.configured || !consent) { if (invalid) setError(invalid); return; }
    const abort = new AbortController(); controller.current = abort;
    setPhase("sampling"); setProgress({ done: 0, total: 0 }); setError(""); setMessage(""); setReview(null); setReviewMedia(null);
    const selectedRoad = road, selectedCabin = cabin;
    let submitted = false;
    try {
      const frames = await sampleFrames({ road: roadVideo.current, cabin: cabin ? cabinVideo.current : null, startSeconds: start, endSeconds: end, cabinOffsetSeconds: offset,
        onProgress: (done, total) => setProgress({ done, total }), signal: abort.signal });
      const input: DriveReviewInput = { title: title.trim() || "運転映像の検証", startSeconds: start, endSeconds: end,
        road: { filename: selectedRoad.filename, durationSeconds: selectedRoad.durationSeconds, source: selectedRoad.source },
        cabin: selectedCabin ? { filename: selectedCabin.filename, durationSeconds: selectedCabin.durationSeconds, offsetSeconds: offset } : null, frames };
      setPhase("analyzing");
      submitted = true;
      const response = await fetch("/api/admin/drive-review", { method: "POST", headers: headers(), body: JSON.stringify(input), signal: abort.signal });
      const payload = await response.json() as { review?: DriveReview; error?: string };
      if (!response.ok || !payload.review) throw new Error(payload.error || "解析結果を取得できませんでした。");
      setReview(payload.review); setReceipt(payload.review.id);
      setReviewMedia({ roadUrl: selectedRoad.url, cabinUrl: selectedCabin?.url || null });
      setMessage("解析結果を受信しました。根拠映像を確認し、試験官が内容を確認してください。");
    } catch (e) {
      if (abort.signal.aborted) setMessage(submitted ? "待機を中止しました。送信済みの処理はサーバーで完了する場合があります。" : "画像抽出を中止しました。AIへの送信は行っていません。");
      else setError(e instanceof Error ? e.message : "映像の解析に失敗しました。");
    } finally { if (controller.current === abort) controller.current = null; setPhase("idle"); }
  }

  async function loadReview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault(); if (!receipt.trim() || busy) return;
    setPhase("loading"); setError(""); setMessage("");
    try {
      const response = await fetch(`/api/admin/drive-review?id=${encodeURIComponent(receipt.trim())}`, { headers: headers(), cache: "no-store" });
      const payload = await response.json() as { review?: DriveReview; error?: string };
      if (!response.ok || !payload.review) throw new Error(payload.error || "保存結果が見つかりません。");
      setReview(payload.review); setReviewMedia(null);
      setMessage("保存結果を読み込みました。元動画は保存していないため、この結果からの映像ジャンプは利用できません。");
    } catch (e) { setError(e instanceof Error ? e.message : "保存結果を読み込めませんでした。"); }
    finally { setPhase("idle"); }
  }

  function seekEvidence(seconds: number) {
    if (!review || !road || !reviewMedia || reviewMedia.roadUrl !== road.url || !roadVideo.current) return;
    roadVideo.current.pause(); roadVideo.current.currentTime = Math.min(seconds, roadVideo.current.duration);
    if (cabinVideo.current && cabin && reviewMedia.cabinUrl === cabin.url) {
      cabinVideo.current.pause(); cabinVideo.current.currentTime = Math.max(0, Math.min(seconds + (review.cabin?.offsetSeconds || 0), cabinVideo.current.duration));
    }
    roadVideo.current.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function download() {
    if (!review) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(review, null, 2)], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a"); link.href = url; link.download = `drive-review-${review.id}.json`; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const intervalError = selectionError();
  const canSeek = Boolean(road && reviewMedia?.roadUrl === road.url);
  const unknown = review?.result.criteria.filter(item => item.status === "not_observable").length || 0;
  const notApplicable = review?.result.criteria.filter(item => item.status === "not_applicable").length || 0;

  if (!configuration) return <main className={styles.loginPage}><section className={styles.loginCard}>
    <Link href={`/admin/${encodeURIComponent(accessKey)}`} className={styles.backLink}>← 試験管理へ戻る</Link>
    <div className={styles.eyebrow}>DRIVING OBSERVATION LAB</div><h1>運転映像AIレビュー <span className={styles.badge}>検証版</span></h1>
    <p>車内・前方の動画から、採点候補と根拠場面を確認します。既存のグレード4試験とは独立した試作機能です。</p>
    <div className={styles.notice}><strong>合否判定には使用しないでください</strong><p>映像の間引き解析です。観測できない動作を減点せず、試験官による確認を前提とします。</p></div>
    <form onSubmit={signIn} className={styles.form}><label>管理者パスワード<input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password" autoFocus /></label>
      {error && <p role="alert" className={styles.error}>{error}</p>}<button className={styles.primary} disabled={busy}>{phase === "authenticating" ? "接続を確認しています…" : "検証画面を開く"}</button></form>
  </section></main>;

  return <main className={styles.page}>
    <header className={styles.header}><div><Link href={`/admin/${encodeURIComponent(accessKey)}`} className={styles.backLink}>← 試験管理へ戻る</Link><div className={styles.eyebrow}>DRIVING OBSERVATION LAB</div><h1>運転映像AIレビュー <span className={styles.badge}>検証版</span></h1><p>走行映像から、確認できたことと確認できないことを分けて記録します。</p></div>
      <div className={styles.connection}><span className={configuration.configured ? styles.connected : styles.disconnected}>{configuration.configured ? "Foundry 接続設定済み" : "Foundry 設定待ち"}</span><small>{configuration.provider} / {configuration.model || "モデル未設定"}</small><button className={styles.textButton} disabled={busy} onClick={() => { setConfiguration(null); setPassword(""); }}>ログアウト</button></div></header>

    <div className={styles.notice}><strong>試作・採点補助専用 — 合否判定には使用しないでください</strong><p>選択した最大{maxSeconds}秒の区間のみを1秒ごとの静止画に間引いて解析します。全編未評価・音声未解析です。見落としや誤認識があるため、映像と照らして試験官が確認してください。</p></div>
    {!configuration.configured && <div role="status" className={styles.configWarning}><strong>モデルの接続設定が必要です。</strong> 動画の選択・再生は利用できますが、AI解析は開始できません。接続設定後にログインし直してください。仮の採点結果は表示しません。</div>}
    {error && <div role="alert" className={styles.error}>{error}</div>}
    {message && <div role="status" className={styles.message}>{message}</div>}

    <div className={styles.workspace}>
      <section className={styles.inputPanel} aria-labelledby="video-heading"><div className={styles.sectionHeading}><span>01</span><div><h2 id="video-heading">映像と解析区間</h2><p>元動画はブラウザーで開き、解析用の画像だけを送信します。</p></div></div>
        <form onSubmit={analyze} className={styles.form}>
          <label>試行名<input value={title} onChange={e => setTitle(e.target.value)} maxLength={80} disabled={busy} placeholder="例：コースA・撮影条件の検証" /></label>
          <div className={styles.mediaBlock}><div className={styles.mediaHeading}><h3>前方映像 <span>必須</span></h3><span>ROAD</span></div>
            <div className={styles.mediaActions}><button type="button" className={styles.secondary} disabled={busy} onClick={() => replaceMedia("road", { url: configuration.sample.url, filename: configuration.sample.title, durationSeconds: 0, source: "sample" })}>公開サンプルを読み込む</button><label className={styles.fileButton}>手元の動画を選ぶ<input type="file" accept=".mp4,.webm,.ogv,.ogg" disabled={busy} onChange={e => { selectFile("road", e.target.files?.[0]); e.target.value = ""; }} /></label></div>
            {road ? <><video ref={roadVideo} src={road.url} controls={!busy} muted playsInline preload="metadata" onLoadedMetadata={e => loadedMetadata("road", e.currentTarget.duration)} onError={() => setError("前方映像を再生できません。ファイル形式や公開サンプルの取得状態を確認してください。")} aria-label="前方映像のプレビュー" /><p className={styles.fileName}>{road.filename} <span>{time(road.durationSeconds)}</span></p></> : <div className={styles.videoPlaceholder}><span>ROAD VIDEO</span><p>公開サンプル、または手元の動画を選択</p></div>}
            {road?.source === "sample" && <div className={styles.attribution}><strong>{configuration.sample.title}</strong><p>{configuration.sample.note}</p><p>作者：{configuration.sample.author} ／ <a href={configuration.sample.licenseUrl} target="_blank" rel="noreferrer">{configuration.sample.license}</a> ／ <a href={configuration.sample.sourceUrl} target="_blank" rel="noreferrer">配布元</a></p><p>前方映像のみの参考資料です。日本の運転試験の正解例・不正解例ではありません。</p></div>}
          </div>

          <div className={styles.mediaBlock}><div className={styles.mediaHeading}><h3>車内映像 <span className={styles.optional}>任意</span></h3><span>CABIN</span></div>
            <div className={styles.mediaActions}><label className={styles.fileButton}>車内動画を選ぶ<input type="file" accept=".mp4,.webm,.ogv,.ogg" disabled={busy} onChange={e => { selectFile("cabin", e.target.files?.[0]); e.target.value = ""; }} /></label>{cabin && <button type="button" className={styles.textButton} disabled={busy} onClick={() => replaceMedia("cabin", null)}>車内映像を外す</button>}</div>
            {cabin ? <><video ref={cabinVideo} src={cabin.url} controls={!busy} muted playsInline preload="metadata" onLoadedMetadata={e => loadedMetadata("cabin", e.currentTarget.duration)} onError={() => setError("車内映像を再生できません。別の形式でお試しください。")} aria-label="車内映像のプレビュー" /><p className={styles.fileName}>{cabin.filename} <span>{time(cabin.durationSeconds)}</span></p><label>車内映像の同期ずれ（秒）<input type="number" step="any" value={offset} disabled={busy} onChange={e => setOffset(Number(e.target.value))} /></label><p className={styles.help}>車内の再生時刻＝前方の再生時刻＋この値。前方10秒と車内12秒が同じ場面なら「2」を指定します。</p></> : <p className={styles.help}>車内映像がない項目は「判定不可」とし、0点扱いにはしません。</p>}
          </div>

          <fieldset className={styles.interval} disabled={busy}><legend>解析する区間（前方映像の時刻）</legend><div className={styles.timeFields}><label>開始（秒）<input type="number" min={0} step="any" value={start} onChange={e => { const next = Number(e.target.value); setStart(next); setEnd(current => current <= next || current - next > maxSeconds ? Math.min(road?.durationSeconds || next + maxSeconds, next + maxSeconds) : current); }} /></label><span>→</span><label>終了（秒）<input type="number" min={0} step="any" value={end} onChange={e => setEnd(Number(e.target.value))} /></label></div><p><strong>{time(start)}〜{time(end)}</strong> ／ 最大{maxSeconds}秒・最大{configuration.maxFrames}枚</p><p className={styles.help}>動画全体：{time(road?.durationSeconds || 0)}。この区間以外は未評価です。連続した停止時間や視線を保証するものではありません。</p>{road && intervalError && <p className={styles.validation}>{intervalError}</p>}</fieldset>

          <label className={styles.consent}><input type="checkbox" checked={consent} disabled={busy} onChange={e => setConsent(e.target.checked)} /><span>この映像を解析し、選択区間の画像をAzure Foundryへ送信する権限・許諾があることを確認しました。</span></label>
          <p className={styles.help}>本人特定・感情推定には使用しません。元動画と抽出画像は結果保存には含めません。</p>
          {busy && phase !== "loading" && <div className={styles.progress} role="status" aria-live="polite"><strong>{phase === "sampling" ? `解析用の画像を抽出中 ${progress.done} / ${progress.total || "…"}` : "Foundryで映像を観察しています…"}</strong>{phase === "sampling" && progress.total > 0 && <progress max={progress.total} value={progress.done} />}<p>{phase === "analyzing" ? "受付番号が表示されるまで、画面を閉じたり再読込したりせずにお待ちください。重複送信を避けるため、解析中の中止ボタンは表示していません。" : "AIへの送信前です。画像抽出中は中止できます。"}</p></div>}
          <div className={styles.submitActions}><button className={styles.primary} type="submit" disabled={busy || !configuration.configured || !consent || Boolean(intervalError)}>{phase === "sampling" || phase === "analyzing" ? "解析しています…" : "選択区間をAIでレビュー"}</button>{phase === "sampling" && <button type="button" className={styles.secondary} onClick={() => controller.current?.abort()}>画像抽出を中止</button>}</div>
          <p className={styles.help}>AI利用料は再試行込みの見込み100円以内に制限します。実際の請求額を保証するものではありません。App Service・Storageの料金は別です。</p>
        </form>
      </section>

      <section className={styles.reportPanel} aria-labelledby="report-heading"><div className={styles.sectionHeading}><span>02</span><div><h2 id="report-heading">観察レポート</h2><p>点数だけでなく、根拠と未判定の範囲を確認します。</p></div></div>
        {review ? <><div className={styles.reportTitle}><div><span className={styles.badge}>試験官の確認が必要</span><h3>{review.title}</h3><p>{time(review.startSeconds)}〜{time(review.endSeconds)} ／ {review.frameCount}枚を解析・全編未評価</p></div><button type="button" className={styles.secondary} onClick={download}>結果JSONを保存</button></div>
          <div className={styles.scoreCard}><span>確認できた項目の参考得点</span><div><strong>{review.result.observedScore ?? "—"}</strong><span> / {review.result.observedMaxScore} 点</span></div><p>全{review.result.fullMaxScore}点のうち、映像で評価できた項目のみ。全体得点や合否ではありません。</p><div className={styles.coverage}><span>判定不可 <b>{unknown}</b>項目</span><span>該当場面なし <b>{notApplicable}</b>項目</span></div></div>
          <p className={styles.summary}>{review.result.summary}</p>
          {review.cost && <div className={styles.attribution}><strong>AI利用料の参考額</strong><p>今回の推計：約{review.cost.estimatedActualJpy.toLocaleString("ja-JP", { maximumFractionDigits: 2 })}円 ／ 見積上限：{review.cost.estimatedMaxJpy.toLocaleString("ja-JP", { maximumFractionDigits: 2 })}円 ／ 試行{review.cost.attempts}回</p><p>入力 {review.cost.inputTokens.toLocaleString("ja-JP")} tokens・出力 {review.cost.outputTokens.toLocaleString("ja-JP")} tokens</p><p>{review.cost.note}</p></div>}
          {!review.storage.saved && <p role="alert" className={styles.error}>結果をサーバーへ保存できませんでした。画面を閉じる前に結果JSONを保存してください。</p>}
          <div className={styles.criteria}>{review.result.criteria.map(item => <article className={styles.criterion} key={item.id}><div className={styles.criterionHeading}><h4>{item.title}</h4><span className={`${styles.status} ${item.status === "issue" ? styles.issue : item.status === "observed_ok" ? styles.observed : styles.unknown}`}>{statusLabels[item.status]}</span></div><div className={styles.itemScore}>{item.score === null ? "採点しない" : `${item.score} / ${item.maxScore} 点`}</div><p>{item.comment}</p>{item.evidence.length > 0 && <ul className={styles.evidence}>{item.evidence.map((evidence, i) => <li key={`${evidence.frameId}-${i}`}><button type="button" disabled={!canSeek || busy} onClick={() => seekEvidence(evidence.timeSeconds)} aria-label={`${time(evidence.timeSeconds)}の映像へ移動`}>{time(evidence.timeSeconds)} <span>{evidence.view === "road" ? "前方" : "車内"}</span></button><p>{evidence.description}</p></li>)}</ul>}</article>)}</div>
          {review.result.limitations.length > 0 && <div className={styles.limitations}><h3>今回の解析で分からないこと</h3><ul>{review.result.limitations.map((limitation, i) => <li key={i}>{limitation}</li>)}</ul></div>}
          <dl className={styles.receipt}><div><dt>受付番号</dt><dd>{review.id}</dd></div><div><dt>実行モデル</dt><dd>{review.provider} / {review.model}{review.modelVersion ? `（${review.modelVersion}）` : ""}</dd></div><div><dt>解析日時</dt><dd>{new Date(review.createdAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}（日本時間）</dd></div><div><dt>保存状態</dt><dd>{review.storage.saved ? "結果を保存済み（元動画・画像は保存しません）" : "未保存"}</dd></div></dl>
        </> : <div className={styles.emptyReport}><div className={styles.emptyIcon}>▶</div><h3>映像を選んで、レビューを開始</h3><p>観察できた項目の採点候補と、根拠になった時刻をここに表示します。</p><p>見えていないことを「できていない」と判断しません。</p><div><span>映像を選択</span><span>区間を指定</span><span>根拠を確認</span></div></div>}
        <details className={styles.loadSaved}><summary>受付番号から保存済みの結果を開く</summary><form onSubmit={loadReview}><label>受付番号<input value={receipt} onChange={e => setReceipt(e.target.value)} disabled={busy} placeholder="保存した結果の受付番号" required /></label><button type="submit" className={styles.secondary} disabled={busy}>{phase === "loading" ? "読込中…" : "保存結果を開く"}</button></form><p>別の試験結果や受験者情報は読み込みません。元動画は保存していません。</p></details>
      </section>
    </div>
  </main>;
}
