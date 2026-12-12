// 「同期」ボタンの処理：ドライブから読む → まとめる → ドライブへ書く

import type { Channels, Library } from './library';
import { mergeChannels, mergeLibraries, sameLibrary, sameRecords, type MergeStats } from './merge';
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
  stats: MergeStats;
  uploaded: boolean;
}

export async function syncLibrary(local: Library, deps: SyncDeps, localChannels: Channels = {}, retried = false): Promise<SyncResult> {
  const read = deps.read ?? readRemote;
  const write = deps.write ?? writeRemote;
  try {
    const token = await deps.getToken();
    const remote = await read(token);
    const remoteChannels = remote.channels ?? {};
    const { merged, stats } = mergeLibraries(local, remote.library);
    const channels = mergeChannels(localChannels, remoteChannels);
    const needUpload = remote.fileId === null || !sameLibrary(merged, remote.library) || !sameRecords(channels, remoteChannels);
    if (needUpload) await write(token, remote.fileId, merged, channels);
    return { library: merged, channels, stats, uploaded: needUpload };
  } catch (e) {
    if (e instanceof DriveAuthError && !retried) {
      deps.onAuthError();
      return syncLibrary(local, deps, localChannels, true);
    }
    throw e;
  }
}
