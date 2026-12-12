// Googleログインの設定。クライアントIDは秘密情報ではない（ブラウザに必ず公開される値）。
// Google Cloud コンソール → 「APIとサービス」→「認証情報」で作成した「ウェブ アプリケーション」のID。
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? '';

// アプリ専用の隠しフォルダ（appDataFolder）だけを読み書きできる権限。
// ドライブ上の他のファイルは見えない・触れない。
export const GOOGLE_SCOPES = 'https://www.googleapis.com/auth/drive.appdata openid email';
