import { useState } from 'react';
import { JOURNAL_MOODS, journalMoodEmoji, journalMoodLabel } from '@orulink/shared';
import { IconCheck, IconClose } from '@/components/Icons';
import { JournalSelect } from './JournalControls';
import styles from './JournalPage.module.css';

export function JournalMoodPicker({ value, knownMoods, onChange }: {
  value: string | null; knownMoods: string[]; onChange: (value: string | null) => void;
}) {
  const [text, setText] = useState('');
  const custom = value && !JOURNAL_MOODS.some(mood => mood.value === value);
  const customMoods = [...new Set(knownMoods)].filter(mood => !JOURNAL_MOODS.some(item => item.value === mood));
  function applyCustom() {
    const label = text.trim(); if (!label) return;
    onChange(JOURNAL_MOODS.find(mood => mood.label === label || mood.value === label)?.value ?? label);
    setText('');
  }
  return <div className={styles.moodField}>
    <div className={styles.moodHeading}><span>心情</span><button type="button" aria-pressed={value === null} onClick={() => { onChange(null); setText(''); }}>不记录</button></div>
    <div className={styles.moodOptions} role="group" aria-label="心情">{JOURNAL_MOODS.map(mood => <button type="button" key={mood.value} aria-pressed={value === mood.value} onClick={() => { onChange(mood.value); setText(''); }}>
      <span aria-hidden="true">{mood.emoji}</span>{mood.label}{value === mood.value ? <IconCheck size={13} /> : null}
    </button>)}</div>
    {custom ? <div className={styles.customMood}><span>{journalMoodEmoji(value)} {journalMoodLabel(value)}</span><button type="button" aria-label="清除自定义心情" onClick={() => onChange(null)}><IconClose size={14} /></button></div> : null}
    <div className={styles.moodInput}><input aria-label="自定义心情" value={text} maxLength={20} placeholder="自己的心情，回车使用" onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); applyCustom(); } }} />
      <button type="button" disabled={!text.trim()} onClick={applyCustom}>使用</button></div>
    {customMoods.length ? <JournalSelect label="用过的心情" value={value ?? ''} placeholder="选择用过的心情" searchable options={customMoods.map(mood => ({ value: mood, label: `${journalMoodEmoji(mood)} ${journalMoodLabel(mood)}` }))} onChange={onChange} /> : null}
  </div>;
}
