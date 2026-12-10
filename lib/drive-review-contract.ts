export const DRIVE_REVIEW_VERSION = "drive-observation-poc-20261210-v1";
export const MAX_DRIVE_SECONDS = 20;
export const MAX_DRIVE_FRAMES = 42;
export const DRIVE_FRAME_INTERVAL = 1;

export type DriveView = "road" | "cabin";
export type DriveFrame = { id: string; view: DriveView; timeSeconds: number; dataUrl: string };
export type DriveRoad = { filename: string; durationSeconds: number; source: "sample" | "upload" };
export type DriveCabin = { filename: string; durationSeconds: number; offsetSeconds: number };
export type DriveReviewInput = { title: string; startSeconds: number; endSeconds: number; road: DriveRoad; cabin: DriveCabin | null; frames: DriveFrame[] };
export type DriveStatus = "observed_ok" | "issue" | "not_observable" | "not_applicable";
export type DriveEvidence = { frameId: string; timeSeconds: number; view: DriveView; description: string };
export type DriveCriterion = { id: string; title: string; maxScore: number; score: number | null; status: DriveStatus; evidence: DriveEvidence[]; comment: string };
export type DriveReview = {
  id: string; createdAt: string; title: string; startSeconds: number; endSeconds: number;
  road: DriveRoad; cabin: DriveCabin | null; frameCount: number; model: string; modelVersion?: string; provider: string;
  result: { criteria: DriveCriterion[]; summary: string; limitations: string[]; observedScore: number | null; observedMaxScore: number; fullMaxScore: number; needsHumanReview: true };
  storage: { saved: boolean };
  rubricVersion: string; usage?: unknown;
  cost?: { estimatedMaxJpy: number; estimatedActualJpy: number; inputTokens: number; outputTokens: number; attempts: number; fxJpyPerUsd: number; taxMultiplier: number; note: string };
  frameManifest?: { frameId: string; timeSeconds: number; view: DriveView; sha256: string }[];
};

// Provisional rubric, not SECOM's certification standard or a licensing test.
export const DRIVE_REVIEW_RULES = [
  { id: "D01", title: "車線内での走行", description: "見えている車線や道路の範囲に対する車両の位置・ふらつき。車幅の正確な計測は行わない。", maxScore: 5, view: "road" },
  { id: "D02", title: "前方車両への配慮", description: "前方車両への明らかな接近や追従状況。正確な車間距離や速度は映像だけで断定しない。", maxScore: 5, view: "road" },
  { id: "D03", title: "歩行者・自転車への配慮", description: "映っている歩行者・自転車との関係。該当する相手や場面がないときは非該当。", maxScore: 5, view: "road" },
  { id: "D04", title: "交差点・合流場面での動き", description: "映像から確認できる進入・進路変更の動き。車外映像から運転者の安全確認を推定しない。", maxScore: 5, view: "road" },
  { id: "D05", title: "信号・停止線付近の動き", description: "信号・停止線が明瞭なときの車両の動き。停止時間や完全停止は離散画像だけでは証明できない。", maxScore: 5, view: "road" },
  { id: "D06", title: "シートベルトの見える着用状態", description: "ベルト経路が明確に見える場合だけ評価。体格・服装・顔つき等を評価しない。", maxScore: 5, view: "cabin" },
  { id: "D07", title: "運転中の端末操作", description: "手元と端末・操作動作が明瞭な場合だけ評価。映っていない時間に操作していないとは判定しない。", maxScore: 5, view: "cabin" },
  { id: "D08", title: "頭部の向きによる確認動作", description: "見える頭部の向きの変化だけを観察。実際の視線やミラー確認の完了・注意力・内面は断定しない。", maxScore: 5, view: "cabin" },
] as const;

export const DRIVE_SAMPLE = {
  id: "commons-urban-cc0", title: "市街地ドラレコ映像（海外・前方のみ）",
  previewStartSeconds: 60,
  url: "/samples/dashcam-urban-cc0.webm",
  sourceUrl: "https://commons.wikimedia.org/wiki/File:Dashcam_Recording_(urban).ogv",
  author: "Fernost", license: "CC0 1.0", licenseUrl: "https://creativecommons.org/publicdomain/zero/1.0/",
  note: "2013年公開の海外走行映像。日本の試験基準の正解映像ではありません。車内・速度・GPS等の測定値はありません。Wikimediaの480p VP9変換版を使用し、内容の編集はしていません。",
};
