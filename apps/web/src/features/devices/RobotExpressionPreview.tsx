import type { robotExpressionScenes } from '@orulink/shared';

type Expression = (typeof robotExpressionScenes)[number]['id'];

/** Small illustrations of the preset, independent of device execution status. */
export function RobotExpressionPreview({ preset }: { preset: Expression }) {
  const colors: Record<Expression, string> = {
    standby: '#93DDD4', thinking: '#BCAFFF', speaking: '#91CFFF', happy_eyes: '#FFBD69',
    love: '#FF8FB5', curious: '#93DDD4', wink: '#83C7FF', sleepy: '#B9ACFF',
    focused: '#8FCBB8', surprised: '#FFC978', angel: '#FFD88A', hero: '#7EC8FF', off: '#ACB9CB',
    gentle_listening:'#73DBCC', thoughtful_glance:'#B9ACFF', bright_reply:'#83C7FF', soft_smile:'#FFD88A',
  };
  const color = colors[preset];
  const closed = preset === 'happy_eyes' || preset === 'sleepy';
  const eyeHeight = ['focused','hero','thinking','thoughtful_glance','soft_smile'].includes(preset) ? 10 : preset === 'surprised' || preset === 'curious' ? 19 : 15;
  return <svg viewBox="0 0 88 68" fill="none" aria-hidden="true" focusable="false">
    <rect x="3" y="6" width="82" height="56" rx="18" fill="#DCE5EE"/>
    <rect x="4" y="4" width="80" height="56" rx="17" fill="#172C42"/>
    <rect x="9" y="9" width="70" height="46" rx="13" fill="#203C53"/>
    <path d="M18 13H36" stroke="#597386" strokeWidth="2" strokeLinecap="round" opacity=".45"/>
    {preset === 'off' ? <g stroke={color} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
      <path d="M53 26a13 13 0 1 0 3 13M53 19v8H45"/>
    </g> : <g fill={color} stroke={color} strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
      {closed ? <>
        <path d={preset === 'happy_eyes' ? 'M23 34Q29 24 35 34M53 34Q59 24 65 34' : 'M23 32Q29 35 35 32M53 32Q59 35 65 32'} fill="none"/>
      </> : <>
        {preset === 'wink' ? <path d="M23 32Q29 37 35 32" fill="none"/> : <rect x="23" y={32-eyeHeight/2} width="12" height={eyeHeight} rx={preset === 'surprised' ? 6 : 5} stroke="none"/>}
        <rect x="53" y={32-eyeHeight/2} width="12" height={eyeHeight} rx={preset === 'surprised' ? 6 : 5} stroke="none"/>
      </>}
      {preset === 'speaking' || preset === 'bright_reply' ? <path d="M39 44L39 46M44 42V48M49 44V46" fill="none" strokeWidth="2.5"/> : null}
      {preset === 'love' || preset === 'angel' ? <path d="M44 47l-4-4c-3-3 1-6 4-3 3-3 7 0 4 3z" stroke="none"/> : null}
      {preset === 'happy_eyes' || preset === 'wink' || preset === 'soft_smile' ? <path d="M40 44q4 3 8 0" fill="none" strokeWidth="2"/> : null}
      {preset === 'thinking' || preset === 'thoughtful_glance' ? <g stroke="none"><circle cx="41" cy="46" r="1.5"/><circle cx="46" cy="46" r="1.5"/><circle cx="51" cy="46" r="1.5"/></g> : null}
      {preset === 'curious' ? <path d="M67 16c0-4 7-4 7 0 0 3-4 2-4 5m0 4h.01" fill="none" strokeWidth="2"/> : null}
      {preset === 'sleepy' ? <path d="M67 15h6l-6 6h6" fill="none" strokeWidth="2"/> : null}
      {preset === 'angel' ? <ellipse cx="44" cy="8" rx="14" ry="4" fill="#172C42" strokeWidth="2"/> : null}
      {preset === 'hero' ? <path d="M17 21l8-4 19 5 19-5 8 4" fill="none" strokeWidth="2"/> : null}
      {preset === 'surprised' ? <circle cx="44" cy="46" r="2.5" stroke="none"/> : null}
    </g>}
  </svg>;
}
