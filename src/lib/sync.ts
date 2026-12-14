// 「同期」ボタンの処理：ドライブから読む → まとめる → ドライブへ書く

import type { Channels, Library, Prefs } from './library';
import { mergeChannels, mergeLibraries, mergePrefs, sameLibrary, sameRecords, type MergeStats } from './merge';
import { readRemote, writeRemote, DriveAuthError } from './drive';

export interface SyncDeps {
  getToken: () => Promise<string>;
  onAuthError: () => void;
  read?: typeof readRemote;
  write?: typeof writeRemote;
}

export interface SyncResult {
  library: Library;
  channels: Channels;
  prefs?: Prefs;
  stats: MergeStats;
  uploaded: boolean;
}

export async function syncLibrary(
  local: Library,
  deps: SyncDeps,
  localChannels: Channels = {},
  localPrefs?: Prefs,
  retried = false,
): Promise<SyncResult> {
  const read = deps.read ?? readRemote;
  const write = deps.write ?? writeRemote;
  try {
    const token = await deps.getToken();
    const remote = await read(token);
    const remoteChannels = remote.channels ?? {};
    const { merged, stats } = mergeLibraries(local, remote.library);
    const channels = mergeChannels(localChannels, remoteChannels);
    const prefs = mergePrefs(localPrefs, remote.prefs);
    const needUpload =
      remote.fileId === null ||
      !sameLibrary(merged, remote.library) ||
      !sameRecords(channels, remoteChannels) ||
      JSON.stringify(prefs) !== JSON.stringify(remote.prefs);
    if (needUpload) await write(token, remote.fileId, merged, channels, prefs);
    return { library: merged, channels, prefs, stats, uploaded: needUpload };
  } catch (e) {
    if (e instanceof DriveAuthError && !retried) {
      deps.onAuthError();
      return syncLibrary(local, deps, localChannels, localPrefs, true);
    }
    throw e;
  }
}
