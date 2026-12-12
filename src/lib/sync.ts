// 「同期」ボタンの処理：ドライブから読む → まとめる → ドライブへ書く

import type { Library } from './library';
import { mergeLibraries, sameLibrary, type MergeStats } from './merge';
import { readRemote, writeRemote, DriveAuthError } from './drive';

export interface SyncDeps {
  getToken: () => Promise<string>;
  onAuthError: () => void;
  read?: typeof readRemote;
  write?: typeof writeRemote;
}

export interface SyncResult {
  library: Library;
  stats: MergeStats;
  uploaded: boolean;
}

export async function syncLibrary(local: Library, deps: SyncDeps, retried = false): Promise<SyncResult> {
  const read = deps.read ?? readRemote;
  const write = deps.write ?? writeRemote;
  try {
    const token = await deps.getToken();
    const remote = await read(token);
    const { merged, stats } = mergeLibraries(local, remote.library);
    const needUpload = remote.fileId === null || !sameLibrary(merged, remote.library);
    if (needUpload) await write(token, remote.fileId, merged);
    return { library: merged, stats, uploaded: needUpload };
  } catch (e) {
    if (e instanceof DriveAuthError && !retried) {
      deps.onAuthError();
      return syncLibrary(local, deps, true);
    }
    throw e;
  }
}
