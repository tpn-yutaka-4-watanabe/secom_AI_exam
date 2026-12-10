import urban from "./samples/gemini-drive-urban.json";
import wintry from "./samples/gemini-drive-wintry.json";
import type { GeminiJobView } from "./gemini-drive-contract";

export const GEMINI_SAVED_SAMPLES = [
  {
    id: "wintry", title: "約40分・冬の走行映像（4区間の検証結果）",
    url: "https://upload.wikimedia.org/wikipedia/commons/transcoded/0/01/Wintry_Dashcam_%28Feb_2016%2C_720p%29.webm/Wintry_Dashcam_%28Feb_2016%2C_720p%29.webm.480p.vp9.webm",
    filename: "wintry-dashcam-480p.webm", author: "brownpau", license: "CC BY 3.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Wintry_Dashcam_(Feb_2016,_720p).webm",
    job: wintry as GeminiJobView,
  },
  {
    id: "urban", title: "約2分・市街地の走行映像（本番の検証結果）",
    url: "/samples/dashcam-urban-cc0.webm", filename: "dashcam-urban-cc0.webm",
    author: "Fernost", license: "CC0 1.0",
    sourceUrl: "https://commons.wikimedia.org/wiki/File:Dashcam_Recording_(urban).ogv",
    job: urban as GeminiJobView,
  },
];
