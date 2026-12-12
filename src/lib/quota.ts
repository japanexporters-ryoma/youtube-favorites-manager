// Gemini APIの1日の上限は、米国太平洋時間の0時にリセットされる
// （https://ai.google.dev/gemini-api/docs/rate-limits）。日本時間では冬は17時、夏時間中は16時。

/** 次に太平洋時間の0時になる時刻（ミリ秒）。余裕を見て2分後にする。 */
export function nextQuotaReset(now: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    hourCycle: 'h23',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  }).formatToParts(new Date(now));
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value ?? 0);
  const elapsed = ((n('hour') * 60 + n('minute')) * 60 + n('second')) * 1000 + (now % 1000);
  // 夏時間の切り替わる日は1時間ずれることがあるが、その場合も次に開いたときに再開される
  return now - elapsed + 24 * 3600 * 1000 + 2 * 60 * 1000;
}

/** 日本時間（端末の時刻表示）で「12/13 17:02」のように表す */
export function formatResetTime(t: number): string {
  const d = new Date(t);
  return `${d.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })} ${d.toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' })}`;
}
