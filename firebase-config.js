/* Firebase 網頁設定碼（網站放在 GitHub Pages，要在這裡填）。
   到 Firebase 主控台「專案設定 > 一般 > 你的應用程式」複製 firebaseConfig 整段，把 null 換掉：
   window.FIREBASE_CONFIG = { apiKey: "…", authDomain: "…", projectId: "…", storageBucket: "…", messagingSenderId: "…", appId: "…" };
   這段設定本來就會公開在網頁裡，不是密碼；誰能讀寫資料由 firebase/firestore.rules 決定。
   還是 null 時，網站只能用「本機模式」（不登入，資料只存在那台裝置）。 */
window.FIREBASE_CONFIG = null;
