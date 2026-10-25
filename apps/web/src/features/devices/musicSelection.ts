export type SelectableTrack={id:string;kind:'music'|'effect';category:string;durationMs?:number};
export type MusicSection='music'|'game'|'effect';
export function inMusicSection(track:SelectableTrack,section:MusicSection):boolean {
  const shortCue=track.durationMs!==undefined&&track.durationMs<10000;
  return section==='game'?track.category==='game':section==='effect'?(track.kind==='effect'||shortCue)&&track.category!=='game':track.kind==='music'&&!shortCue&&track.category!=='game';
}
export function pickMusicTrack<T extends SelectableTrack>(tracks:T[],history:string[],currentId?:string):T|undefined {
  let pool=tracks.filter(v=>!history.includes(v.id)&&v.id!==currentId);
  if(!pool.length)pool=tracks.filter(v=>v.id!==currentId);
  if(!pool.length)pool=tracks;
  return pool[Math.floor(Math.random()*pool.length)];
}
