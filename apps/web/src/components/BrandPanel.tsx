import type { ReactNode } from 'react';

import { RobotImage, type BackgroundKey, type RobotKey } from './Picture.js';
import styles from './BrandPanel.module.css';

// One continuous contour gives the glass surface and its curved tail the same edge.
const dialoguePath = 'M 40 1 H 331 Q 359 1 359 29 V 121 Q 359 149 331 149 H 44 C 26 149 14 154 2 159 C 10 147 13 138 13 122 V 29 Q 13 1 40 1 Z';
const dialogueMask = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 160" preserveAspectRatio="none"><path d="${dialoguePath}" fill="black"/></svg>`)}")`;
const sideDialoguePath = 'M 49 5 C 130 0 246 1 322 6 C 349 7 359 20 358 45 L 354 125 C 353 147 342 155 320 154 L 51 158 C 29 159 18 146 18 127 V 110 C 18 103 7 99 2 88 C 12 90 21 82 21 73 L 24 33 C 25 14 33 6 49 5 Z';
const sideDialogueMask = `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 160" preserveAspectRatio="none"><path d="${sideDialoguePath}" fill="black"/></svg>`)}")`;

function DialogueSurface({ tone = 'welcome', tail = 'bottom-left' }: { tone?: 'welcome' | 'hint'; tail?: 'bottom-left' | 'left' }) {
  const path = tail === 'left' ? sideDialoguePath : dialoguePath;
  const mask = tail === 'left' ? sideDialogueMask : dialogueMask;
  return <>
    <span className={styles.bubbleSurface} data-tone={tone} style={{ maskImage: mask }} aria-hidden="true" />
    <svg className={styles.bubbleOutline} viewBox="0 0 360 160" preserveAspectRatio="none" aria-hidden="true">
      <path d={path} fill="none" stroke="white" strokeOpacity=".88" strokeWidth="1.2" vectorEffect="non-scaling-stroke" />
    </svg>
  </>;
}

/**
 * 认证场景中的品牌介绍与机器人；全屏背景、页头由 AuthLayout 统一管理。
 */

export interface ValuePoint {
  icon: ReactNode;
  title: string;
  description: string;
}

export interface BrandPanelProps {
  background: BackgroundKey;
  robot: RobotKey;
  /** 右上角标语 */
  topSlogan?: string;
  /** 主标题，支持把部分文字做成品牌蓝 */
  title: ReactNode;
  subtitle?: string;
  valuePoints?: ValuePoint[];
  /** 机器人的对话气泡 */
  speech?: string;
  speechTitle?: string;
  encouragement?: string;
  encouragementTitle?: string;
  /** 手写体标语 */
  handwritten?: string;
  /** 控制是否显示次要气泡。 */
  showEncouragement?: boolean;
  /** 认证页共享竖排功能与步道上的机器人布局。 */
  appearance?: 'default' | 'campus';
  /** 标题与价值点之间的自定义内容（如副按钮） */
  children?: ReactNode;
}

export function BrandPanel({
  robot,
  title,
  subtitle,
  valuePoints = [],
  speech,
  speechTitle = '嘿，同学！',
  encouragement = '学习、生活、成长，每一步都有伙伴在身旁。',
  encouragementTitle = '今天，也值得期待',
  handwritten,
  showEncouragement = true,
  appearance = 'default',
  children,
}: BrandPanelProps) {
  return (
    <section className={styles.panel} data-appearance={appearance}>
      <div className={styles.content}>
        <h1 className={styles.title}>{title}</h1>
        {subtitle ? <p className={styles.subtitle}>{subtitle}</p> : null}
        {children}
      </div>
      <div className={styles.details}>
        {valuePoints.length > 0 ? (
          <ul className={styles.points}>
            {valuePoints.map((point) => (
              <li className={styles.point} key={point.title}>
                <span className={styles.pointIcon}>{point.icon}</span>
                <div>
                  <p className={styles.pointTitle}>{point.title}</p>
                  <p className={styles.pointText}>{point.description}</p>
                </div>
              </li>
            ))}
          </ul>
        ) : null}

        <div className={styles.robotZone}>
          <p className={styles.stageNote}>
            {(handwritten ?? '在更大的世界里，\n成为更好的自己').split('\n').map((line, index) => (
              <span className={styles.stageLine} key={index}>{line}</span>
            ))}
          </p>
          <div className={styles.robotGlow} aria-hidden="true" />
          <RobotImage robot={robot} className={styles.robot} />
          {speech ? (
            <div className={styles.speech}>
              <DialogueSurface tail={appearance === 'campus' ? 'left' : 'bottom-left'} />
              {appearance === 'campus' ? (
                <svg className={styles.speechDoodle} viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                  <path d="M 16 4 L 16 9 M 25 8 L 22 12 M 29 17 L 24 17 M 25 26 L 22 22 M 7 8 L 10 12 M 3 17 L 8 17" />
                  <path d="M 12 20 Q 16 24 20 20" />
                </svg>
              ) : null}
              <strong>{speechTitle}</strong>
              <p>{speech}</p>
            </div>
          ) : null}
          {showEncouragement ? <div className={styles.encouragement}>
            <DialogueSurface tone="hint" />
            <strong>{encouragementTitle}</strong>
            <p>{encouragement}</p>
          </div> : null}
        </div>
      </div>
    </section>
  );
}

/** 用户指定的校园 Logo，独立保存在本项目中，不依赖外部工程路径。 */
export function LogoMark({ size = 36 }: { size?: number }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}brand/shiguang-campus-logo.png`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      style={{ objectFit: 'contain', flexShrink: 0 }}
    />
  );
}
