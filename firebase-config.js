/* Firebase 網頁設定碼（網站放在 GitHub Pages，要在這裡填）。
   到 Firebase 主控台「專案設定 > 一般 > 你的應用程式」複製 firebaseConfig 整段，把 null 換掉：
   window.FIREBASE_CONFIG = { apiKey: "…", authDomain: "…", projectId: "…", storageBucket: "…", messagingSenderId: "…", appId: "…" };
   這段設定本來就會公開在網頁裡，不是密碼；誰能讀寫資料由 firebase/firestore.rules 決定。
   改回 null 時，網站只能用「本機模式」（不登入，資料只存在那台裝置）。 */
window.FIREBASE_CONFIG = {
  apiKey: "AIzaSyCeJ2p36--Nsrrll8_R0GEoXHzBowMtcqM",
  authDomain: "ymade-money-splitter.firebaseapp.com",
  projectId: "ymade-money-splitter",
  storageBucket: "ymade-money-splitter.firebasestorage.app",
  messagingSenderId: "943384532217",
  appId: "1:943384532217:web:242369f3f71514e2007e28"
};
/* Google Identity Services 用的網頁用戶端 ID（OAuth Web Client ID，可公開、不是密鑰；
   用於繞開 firebaseapp.com 中繼頁，解決 iOS Safari 跨網域登入錯誤） */
window.GOOGLE_CLIENT_ID = "943384532217-grrf478l4pij33s9olbb10c7054gqf74.apps.googleusercontent.com";

