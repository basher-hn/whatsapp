import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getDatabase,
  ref,
  set,
  push,
  update,
  get,
  remove,
  onValue,
  onChildAdded,
  onDisconnect,
  off
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

export const IMGBB_API_KEY = "7bda3bf52a9ffd11f33da5310528457c";

export const DEFAULT_AVATAR = "https://ui-avatars.com/api/?name=User&background=128c7e&color=fff";
export const DEFAULT_COVER = "https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=800&auto=format&fit=crop&q=60";

const firebaseConfig = {
  apiKey: "AIzaSyCcPa2lGLpReDRd5o6ACMBiQvuj9S8OkbA",
  authDomain: "update-cd9a1.firebaseapp.com",
  databaseURL: "https://update-cd9a1-default-rtdb.firebaseio.com",
  projectId: "update-cd9a1",
  storageBucket: "update-cd9a1.appspot.com",
  messagingSenderId: "332948900001",
  appId: "1:332948900001:android:f44931f1e1039bcb4048e0"
};

const app = initializeApp(firebaseConfig);
export const auth = getAuth(app);
export const db = getDatabase(app);

export const authApi = {
  onAuthStateChanged,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  GoogleAuthProvider,
  signInWithPopup,
  signOut
};

export const dbApi = {
  ref,
  set,
  push,
  update,
  get,
  remove,
  onValue,
  onChildAdded,
  onDisconnect,
  off
};

const COUNTRY_BY_CODE = {
  IQ: { name: "العراق", flag: "🇮🇶" },
  EG: { name: "مصر", flag: "🇪🇬" },
  SA: { name: "السعودية", flag: "🇸🇦" },
  JO: { name: "الأردن", flag: "🇯🇴" },
  AE: { name: "الإمارات", flag: "🇦🇪" },
  KW: { name: "الكويت", flag: "🇰🇼" },
  LB: { name: "لبنان", flag: "🇱🇧" },
  PS: { name: "فلسطين", flag: "🇵🇸" },
  QA: { name: "قطر", flag: "🇶🇦" },
  BH: { name: "البحرين", flag: "🇧🇭" },
  OM: { name: "عمان", flag: "🇴🇲" },
  YE: { name: "اليمن", flag: "🇾🇪" },
  SY: { name: "سوريا", flag: "🇸🇾" },
  MA: { name: "المغرب", flag: "🇲🇦" },
  DZ: { name: "الجزائر", flag: "🇩🇿" },
  TN: { name: "تونس", flag: "🇹🇳" },
  LY: { name: "ليبيا", flag: "🇱🇾" },
  SD: { name: "السودان", flag: "🇸🇩" }
};

export function getCountryFlag(countryName) {
  const clean = String(countryName || "").trim();
  for (const code in COUNTRY_BY_CODE) {
    if (clean.includes(COUNTRY_BY_CODE[code].name)) {
      return COUNTRY_BY_CODE[code].flag;
    }
  }
  return "🌍";
}

export async function detectAutoCountry() {
  try {
    const cached = JSON.parse(localStorage.getItem("wa_auto_country") || "null");
    if (cached && cached.name && Date.now() - cached.ts < 86400000) return cached.name;
  } catch (e) {}

  try {
    const res = await fetch("https://ipwho.is/");
    const data = await res.json();
    if (data && data.success && data.country_code) {
      const cc = String(data.country_code).toUpperCase();
      const name = COUNTRY_BY_CODE[cc] ? COUNTRY_BY_CODE[cc].name : (data.country || "العراق");
      localStorage.setItem("wa_auto_country", JSON.stringify({ name, ts: Date.now() }));
      return name;
    }
  } catch (e) {}
  return "العراق";
}

export async function uploadToImgBB(file) {
  const formData = new FormData();
  formData.append("image", file);
  const res = await fetch(`https://api.imgbb.com/1/upload?key=${IMGBB_API_KEY}`, {
    method: "POST",
    body: formData
  });
  const json = await res.json();
  if (!json.success || !json.data || !json.data.url) {
    throw new Error("فشل رفع الصورة على ImgBB");
  }
  return json.data.display_url || json.data.url;
}

export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function formatClock(ts) {
  if (!ts) return "";
  const d = new Date(ts);
  return d.getHours().toString().padStart(2, "0") + ":" + d.getMinutes().toString().padStart(2, "0");
}

export function getChatId(uid1, uid2) {
  return uid1 < uid2 ? `${uid1}_${uid2}` : `${uid2}_${uid1}`;
}
