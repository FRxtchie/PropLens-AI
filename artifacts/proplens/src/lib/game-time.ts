/** nflverse schedule wall-clock times are America/New_York, not UTC or the viewer's timezone. */
export function scheduleKickoffIso(day: string, time: string | null): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !time || !/^\d{1,2}:\d{2}$/.test(time)) return null;
  const [y,m,d] = day.split("-").map(Number);
  const [h,min] = time.split(":").map(Number);
  if (h! > 23 || min! > 59) return null;
  const probe = Date.UTC(y!,m!-1,d!,h!,min!);
  if (new Date(probe).toISOString().slice(0,10) !== day) return null;
  const parts = new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour12:false,year:"numeric",month:"2-digit",day:"2-digit",hour:"2-digit",minute:"2-digit"}).formatToParts(new Date(probe));
  const value = (key:string) => Number(parts.find(p=>p.type===key)?.value);
  const wall = Date.UTC(value("year"),value("month")-1,value("day"),value("hour")%24,value("minute"));
  return new Date(probe-(wall-probe)).toISOString();
}

export function localKickoffLabel(day:string,time:string|null,timeZone?:string) {
  const iso = scheduleKickoffIso(day,time);
  return iso ? new Intl.DateTimeFormat(undefined,{weekday:"short",hour:"numeric",minute:"2-digit",timeZoneName:"short",...(timeZone ? {timeZone} : {})}).format(new Date(iso)) : "Kickoff time unavailable";
}

/** Returns display-order games by their actual kickoff timestamp, retaining source order for ties/unknown times. */
export function sortGamesByKickoff<T extends { gameday: string; gametime: string | null }>(games: readonly T[]): T[] {
  return [...games].sort((a, b) => {
    const aIso = scheduleKickoffIso(a.gameday, a.gametime);
    const bIso = scheduleKickoffIso(b.gameday, b.gametime);
    if (!aIso || !bIso) return aIso ? -1 : bIso ? 1 : 0;
    return Date.parse(aIso) - Date.parse(bIso);
  });
}
