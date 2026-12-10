"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { GeminiJobView } from "@/lib/gemini-drive-contract";
import type { DriveReview } from "@/lib/drive-review-contract";
import styles from "./drive-review.module.css";

type SavedSample = { id: string; url: string; filename: string; title: string; sourceUrl: string; author: string; license: string };
type Config = { configured: boolean; model: string; provider: string; chunkBytes: number; maxUploadBytes: number; savedSamples: SavedSample[] };
type Media = { file: File; url: string; duration: number };
type UploadSession = { fingerprint: string; requestId: string; roadId?: string; cabinId?: string };
const apiPath = "/api/admin/drive-review/gemini";
const clock = (n: number) => Number.isFinite(n) ? `${Math.floor(n / 60)}:${Math.floor(n % 60).toString().padStart(2, "0")}` : "—";
const states = { initializing: "開始準備", queued: "開始待ち", processing: "解析中", completed: "完了", failed: "停止" };
const itemStates = { observed_ok: "確認できた", issue: "要確認の動作", not_observable: "判定不可", not_applicable: "該当場面なし" };

export function GeminiReviewClient({ accessKey }: { accessKey: string }) {
  const [password, setPassword] = useState(""), [config, setConfig] = useState<Config | null>(null);
  const [road, setRoad] = useState<Media | null>(null), [cabin, setCabin] = useState<Media | null>(null);
  const [title, setTitle] = useState("運転映像の検証"), [start, setStart] = useState(0), [end, setEnd] = useState(600), [offset, setOffset] = useState(0), [consent, setConsent] = useState(false);
  const [job, setJob] = useState<GeminiJobView | null>(null), [receipt, setReceipt] = useState(""), [mediaJobId, setMediaJobId] = useState<string | null>(null);
  const [savedSample, setSavedSample] = useState(false);
  const [sampleId, setSampleId] = useState("wintry"), [sampleSource, setSampleSource] = useState<SavedSample | null>(null);
  const [busy, setBusy] = useState(false), [progress, setProgress] = useState(""), [error, setError] = useState("");
  const roadVideo = useRef<HTMLVideoElement>(null), cabinVideo = useRef<HTMLVideoElement>(null), urls = useRef(new Set<string>()), session = useRef<UploadSession | null>(null);
  const running = job && ["initializing", "queued", "processing"].includes(job.state) && !job.interrupted;
  const disabled = busy || Boolean(running);
  const headers = () => ({ "x-admin-path": accessKey, "x-admin-password": password });
  useEffect(() => { const current = urls.current; return () => { current.forEach(url => URL.revokeObjectURL(url)); }; }, []);

  async function api(route = "", init?: RequestInit) {
    const response = await fetch(apiPath + route, { ...init, headers: { ...headers(), ...init?.headers }, cache: "no-store" });
    const result = await response.json(); if (!response.ok) throw new Error(result.error || "通信に失敗しました。"); return result;
  }
  useEffect(() => {
    if (!job || !["initializing", "queued", "processing"].includes(job.state)) return;
    let stopped = false;
    const timer = setInterval(async () => {
      try { const response = await fetch(`${apiPath}?job=${encodeURIComponent(job.id)}`, { headers: { "x-admin-path": accessKey, "x-admin-password": password }, cache: "no-store" }); const data = await response.json(); if (!response.ok) throw new Error(data.error || "進捗を読み込めません。"); if (!stopped) setJob(data.job); }
      catch { if (!stopped) setError("進捗の通信が途切れました。採点を再送せず、受付番号から確認してください。"); }
    }, 5000);
    return () => { stopped = true; clearInterval(timer); };
  }, [job?.id, job?.state, accessKey, password]); // eslint-disable-line react-hooks/exhaustive-deps

  async function signIn(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try { setConfig(await api()); } catch (e) { setError(e instanceof Error ? e.message : "認証に失敗しました。"); } finally { setBusy(false); }
  }
  function choose(view: "road" | "cabin", file?: File) {
    if (!file) return;
    if (!/\.(mp4|webm|mov|mpeg|mpg)$/i.test(file.name) || file.size > (config?.maxUploadBytes || 4 * 1024 ** 3)) { setError("MP4・WebM等の4GB以下の動画を選んでください。"); return; }
    const old = view === "road" ? road : cabin; if (old) { URL.revokeObjectURL(old.url); urls.current.delete(old.url); }
    const url = URL.createObjectURL(file); urls.current.add(url);
    if (view === "road") { setRoad({ file, url, duration: 0 }); setStart(0); setEnd(600); } else setCabin({ file, url, duration: 0 });
    setMediaJobId(null); setJob(null); setReceipt(""); setSavedSample(false); setSampleSource(null); setConsent(false); session.current = null; setError("");
  }
  async function sample() {
    if (!config) return; setBusy(true); setError(""); setProgress("公開サンプルと保存済み採点結果を読み込んでいます");
    try {
      const source = config.savedSamples.find(s => s.id === sampleId);
      if (!source) throw new Error("サンプルを選んでください。");
      const data = await api(`?sample=${encodeURIComponent(source.id)}`);
      if (road) { URL.revokeObjectURL(road.url); urls.current.delete(road.url); }
      setRoad({ file: new File([], source.filename, { type: "video/webm" }), url: source.url, duration: 0 });
      if (cabin) { URL.revokeObjectURL(cabin.url); urls.current.delete(cabin.url); setCabin(null); }
      setStart(0); setEnd(data.job.endSeconds); setOffset(0); setConsent(false); session.current = null;
      setJob(data.job); setReceipt(data.job.id); setMediaJobId(data.job.id); setSavedSample(true); setSampleSource(source);
    }
    catch (e) { setError(e instanceof Error ? e.message : "サンプルを取得できません。"); } finally { setBusy(false); setProgress(""); }
  }
  function intervalError() {
    if (!road || !Number.isFinite(road.duration) || road.duration <= 0) return "前方映像の読み込み完了をお待ちください。";
    if (![start, end, offset].every(Number.isFinite) || start < 0 || end <= start || end > road.duration + 0.05 || end - start > 14400) return "解析範囲は動画内の4時間以内で指定してください。";
    if (cabin && (cabin.duration <= 0 || start + offset < 0 || end + offset > cabin.duration + 0.05)) return "車内映像の長さ・同期ずれが指定区間と合っていません。";
    return "";
  }
  async function upload(media: Media, label: string) {
    const extension = media.file.name.split(".").at(-1)?.toLowerCase();
    const mimeType = extension === "webm" ? "video/webm" : extension === "mov" ? "video/quicktime" : ["mpg", "mpeg"].includes(extension || "") ? "video/mpeg" : "video/mp4";
    const created = await api("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "upload", filename: media.file.name, bytes: media.file.size, mimeType }) });
    let received = 0;
    while (received < media.file.size) {
      setProgress(`${label}を転送中 ${Math.round(received / media.file.size * 100)}%`);
      const chunk = media.file.slice(received, Math.min(media.file.size, received + config!.chunkBytes));
      try { const data = await api(`?upload=${created.upload.id}`, { method: "PUT", headers: { "x-upload-offset": String(received), "Content-Type": "application/octet-stream" }, body: chunk }); received = data.upload.received; }
      catch (e) { const status = await api(`?upload=${created.upload.id}`); if (status.upload.received > received) received = status.upload.received; else throw e; }
    }
    return created.upload.id as string;
  }
  async function begin(event: FormEvent) {
    event.preventDefault(); const invalid = intervalError(); if (savedSample || disabled || invalid || !road || !consent) { if (invalid) setError(invalid); return; }
    setBusy(true); setError("");
    const fingerprint = JSON.stringify([road.url, cabin?.url, start, end, offset, title]);
    if (!session.current || session.current.fingerprint !== fingerprint || (job && ["completed", "failed"].includes(job.state))) session.current = { fingerprint, requestId: crypto.randomUUID() };
    const current = session.current;
    try {
      current.roadId ||= await upload(road, "前方映像");
      if (cabin) current.cabinId ||= await upload(cabin, "車内映像");
      setReceipt(current.requestId); setProgress("採点の受付番号を発行しています");
      const data = await api("", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "start", requestId: current.requestId, title, roadUploadId: current.roadId, cabinUploadId: current.cabinId || null, startSeconds: start, endSeconds: end, offsetSeconds: offset }) });
      setJob(data.job); setMediaJobId(data.job.id); setSavedSample(false);
    } catch (e) { setError((e instanceof Error ? e.message : "開始できませんでした。") + (current.roadId ? " 採点開始後の通信エラーの場合は、再送の前に受付番号から確認してください。" : "")); }
    finally { setBusy(false); setProgress(""); }
  }
  async function load(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError("");
    try { const data = await api(`?job=${encodeURIComponent(receipt.trim())}`); setJob(data.job); setMediaJobId(null); setSavedSample(false); }
    catch (e) { setError(e instanceof Error ? e.message : "結果を読み込めません。"); } finally { setBusy(false); }
  }
  function seek(seconds: number) {
    if (job?.id !== mediaJobId || !roadVideo.current || !job) return;
    roadVideo.current.pause(); roadVideo.current.currentTime = seconds;
    if (cabinVideo.current) { cabinVideo.current.pause(); cabinVideo.current.currentTime = seconds + job.offsetSeconds; }
    roadVideo.current.scrollIntoView({ behavior: "smooth", block: "center" });
  }
  function download() {
    if (!job) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(job, null, 2)], { type: "application/json;charset=utf-8" })), a = document.createElement("a"); a.href = url; a.download = `driving-${job.id}.json`; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  function report(result: DriveReview["result"]) {
    return <><div className={styles.scoreCard}><span>確認できた項目の参考得点</span><div><strong>{result.observedScore ?? "—"}</strong><span> / {result.observedMaxScore} 点</span></div><p>全40点への換算・合否判定はしません。判定不可の項目は0点扱いにしません。</p></div><p>{result.summary}</p><div className={styles.criteria}>{result.criteria.map(item => <article key={item.id} className={styles.criterion}><div className={styles.criterionHeading}><h4>{item.title}</h4><span className={styles.status}>{itemStates[item.status]}</span></div><div className={styles.itemScore}>{item.score === null ? "採点しない" : `${item.score} / 5 点`}</div><p>{item.comment}</p>{item.evidence.length > 0 && <ul className={styles.evidence}>{item.evidence.map((e, i) => <li key={`${e.frameId}-${i}`}><button type="button" disabled={job?.id !== mediaJobId || busy} onClick={() => seek(e.timeSeconds)}>{clock(e.timeSeconds)} {e.view === "road" ? "前方" : "車内"}</button><p>{e.description}</p></li>)}</ul>}</article>)}</div><details className={styles.limitations}><summary>この解析の制約</summary><ul>{result.limitations.map((s, i) => <li key={i}>{s}</li>)}</ul></details></>;
  }
  if (!config) return <main className={styles.loginPage}><section className={styles.loginCard}><Link className={styles.backLink} href={`/admin/${accessKey}`}>← 試験管理へ戻る</Link><div className={styles.eyebrow}>DRIVING VIDEO REVIEW</div><h1>運転映像AIレビュー <span className={styles.badge}>10分動画版</span></h1><p>車内・前方の動画を10分単位で解析し、時刻付きの根拠を確認します。</p><form onSubmit={signIn} className={styles.form}><label>管理者パスワード<input type="password" autoComplete="current-password" required value={password} onChange={e => setPassword(e.target.value)} /></label>{error && <p role="alert" className={styles.error}>{error}</p>}<button disabled={busy} className={styles.primary}>検証画面を開く</button></form></section></main>;
  return <main className={styles.page}>
    <header className={styles.header}><div><Link href={`/admin/${accessKey}`} className={styles.backLink}>← 試験管理へ戻る</Link><div className={styles.eyebrow}>DRIVING VIDEO REVIEW</div><h1>運転映像AIレビュー <span className={styles.badge}>10分動画版</span></h1><p>録画全体を一度転送し、10分ごとの観察結果をまとめます。</p></div><div className={styles.connection}><strong>{config.provider} / {config.model}</strong><span>{config.configured ? "接続設定済み" : "接続設定待ち"}</span><Link href={`/admin/${accessKey}/drive-review/frames`}>20秒画像版（Azure）</Link><button className={styles.textButton} disabled={disabled} onClick={() => { setConfig(null); setPassword(""); }}>ログアウト</button></div></header>
    <div className={styles.notice}><strong>試作・試験官による確認が必要です</strong><p>動画ファイルをGoogleへ転送し、1fps・低解像度で解析します。一瞬の動作や小さな信号表示は見落とす場合があります。</p></div>
    {error && <p role="alert" className={styles.error}>{error}</p>}
    <div className={styles.workspace}>
      <section className={styles.inputPanel}><div className={styles.sectionHeading}><span>01</span><div><h2>映像と解析範囲</h2><p>30分以上の動画も自動的に最大10分の区間へ分けて採点します。</p></div></div>
        <form className={styles.form} onSubmit={begin}>
          <label>試行名<input value={title} maxLength={120} onChange={e => setTitle(e.target.value)} disabled={disabled} /></label>
          <div className={styles.mediaBlock}><h3>前方映像（必須）</h3><label>保存済みサンプル<select value={sampleId} disabled={disabled} onChange={e => setSampleId(e.target.value)}>{config.savedSamples.map(s => <option key={s.id} value={s.id}>{s.title}</option>)}</select></label><div className={styles.mediaActions}><button type="button" disabled={disabled} className={styles.secondary} onClick={() => void sample()}>サンプル動画と保存済み結果を開く</button><label className={styles.fileButton}>手元の動画を選ぶ<input type="file" accept=".mp4,.webm,.mov,.mpeg,.mpg" disabled={disabled} onChange={e => { choose("road", e.target.files?.[0]); e.target.value = ""; }} /></label></div>{road && <><video ref={roadVideo} src={road.url} controls muted playsInline preload="metadata" aria-label="前方映像" onLoadedMetadata={e => { const d = e.currentTarget.duration; setRoad(v => v ? { ...v, duration: d } : null); if (Number.isFinite(d)) setEnd(d); }} onError={() => setError("前方映像をブラウザーで読み込めません。MP4・WebM等で保存してください。")} /><p className={styles.fileName}>{road.file.name} ／ {clock(road.duration)}</p></>}<p className={styles.help}>サンプルは過去の採点結果を表示し、AIへ再送しません。{sampleSource && <>作者 {sampleSource.author} ／ {sampleSource.license} ／ <a href={sampleSource.sourceUrl} target="_blank" rel="noreferrer">配布元</a>。内容変更なしの480p変換版です。</>}海外映像で、日本の試験の正解例ではありません。約40分の動画はWikimediaから直接再生します。</p></div>
          <div className={styles.mediaBlock}><h3>車内映像（任意）</h3><label className={styles.fileButton}>車内動画を選ぶ<input type="file" accept=".mp4,.webm,.mov,.mpeg,.mpg" disabled={disabled} onChange={e => { choose("cabin", e.target.files?.[0]); e.target.value = ""; }} /></label>{cabin ? <><video ref={cabinVideo} src={cabin.url} controls muted playsInline preload="metadata" aria-label="車内映像" onLoadedMetadata={e => { const d = e.currentTarget.duration; setCabin(v => v ? { ...v, duration: d } : null); }} /><p>{cabin.file.name} ／ {clock(cabin.duration)}</p><label>車内映像の同期ずれ（秒）<input type="number" step="any" value={offset} disabled={disabled} onChange={e => setOffset(Number(e.target.value))} /></label><p className={styles.help}>車内の時刻＝前方の時刻＋この値。</p><button type="button" disabled={disabled} className={styles.textButton} onClick={() => { URL.revokeObjectURL(cabin.url); urls.current.delete(cabin.url); setCabin(null); setMediaJobId(null); session.current = null; }}>車内映像を外す</button></> : <p className={styles.help}>車内映像がなければ車内3項目は判定不可です。</p>}</div>
          <fieldset className={styles.interval} disabled={disabled}><legend>解析範囲（前方動画の秒数）</legend><div className={styles.timeFields}><label>開始（秒）<input type="number" step="any" min={0} value={start} onChange={e => setStart(Number(e.target.value))} /></label><span>→</span><label>終了（秒）<input type="number" step="any" min={0} value={end} onChange={e => setEnd(Number(e.target.value))} /></label></div><p>{clock(start)}〜{clock(end)} ／ {Math.max(0, Math.ceil((end - start) / 600))}区間</p><p className={styles.help}>各10分区間でAI利用料の見込み100円以内。為替・料金変更等による実際の請求額の保証ではなく、Azureの料金は別です。</p>{road && intervalError() && <p className={styles.error}>{intervalError()}</p>}</fieldset>
          <label className={styles.consent}><input type="checkbox" checked={consent} disabled={disabled} onChange={e => setConsent(e.target.checked)} /><span>選択した動画をGoogle Geminiへ転送・解析する権限があることを確認しました。</span></label><p className={styles.help}>転送するのは元動画です。Google側の一時動画は処理後に削除を試みます。Azureへ保存するのは採点結果と進捗です。</p>
          <button className={styles.primary} disabled={savedSample || disabled || !config.configured || !consent || Boolean(intervalError())}>{disabled ? "処理しています…" : savedSample ? "新しく採点する場合は手元の動画を選択" : "動画を転送して採点開始"}</button>{progress && <p role="status">{progress}</p>}
        </form>
        <details className={styles.loadSaved} open><summary>受付番号から進捗・保存結果を開く</summary><form onSubmit={load}><label>受付番号<input value={receipt} onChange={e => setReceipt(e.target.value)} required disabled={busy} /></label><button className={styles.secondary} disabled={busy}>進捗・結果を確認</button></form><p>動画転送中は画面を閉じずにお待ちください。採点開始後は受付番号を控えると別の画面から確認できます。</p></details>
      </section>
      <section className={styles.reportPanel}><div className={styles.sectionHeading}><span>02</span><div><h2>観察レポート</h2><p>区間ごとの根拠と、走行全体の暫定集計を確認します。</p></div></div>
        {job ? <><div className={styles.reportTitle}><h3>{job.title}</h3><button className={styles.secondary} onClick={download}>結果JSONを保存</button></div><p><strong>{states[job.state]}：{job.phase}</strong></p><p>受付番号：<code>{job.id}</code></p>{savedSample && <p role="status" className={styles.notice}>保存済みの検証結果を表示しています。AIへの送信・再採点は行っていません。追加のAI利用料はかかりません。</p>}<p>{savedSample ? "検証時のAI利用料の参考額" : "AI利用料の参考額・予約額合計"}：約{job.costJpy.toFixed(2)}円</p>{job.error && <p role="alert" className={styles.error}>{job.error}</p>}{job.interrupted && <p className={styles.error}>処理状況の更新が途切れています。応答不明の採点は二重課金防止のため自動再送しません。完了済みの区間は下から確認できます。</p>}{job.summary && <details className={styles.loadSaved} open><summary>走行全体の暫定集計</summary><p>各項目について、観察できた区間の最低点を採用する暫定方式です。正式な試験基準ではありません。</p>{report(job.summary)}</details>}{job.segments.map(s => <details className={styles.loadSaved} key={s.index} open={job.segments.length === 1}><summary>区間{s.index + 1}：{clock(s.startSeconds)}〜{clock(s.endSeconds)} ／ {s.state === "completed" ? "完了" : s.state === "failed" ? "停止" : s.state === "running" ? "解析中" : "待機"}</summary>{s.error && <p className={styles.error}>{s.error}</p>}{s.review && <><p>モデル：{s.review.modelVersion} ／ 参考費用：約{s.review.cost?.estimatedActualJpy}円 ／ {s.review.cost?.attempts}試行</p>{report(s.review.result)}</>}</details>)}</> : <div className={styles.emptyReport}><h3>サンプルの保存結果を見る・動画を採点する</h3><p>公開サンプルは保存済みの検証結果を表示します。新しいAI採点は実行しません。</p><p>10分ごとの採点候補と元動画の根拠時刻がここに表示されます。</p><p>長い動画もアップロードは各カメラ1回です。</p></div>}
      </section>
    </div>
  </main>;
}
