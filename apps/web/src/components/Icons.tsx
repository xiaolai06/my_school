/**
 * 线性图标集。
 *
 * 全部使用 currentColor 描边，随文字颜色变化，避免为每个图标维护一份颜色配置。
 * 尺寸统一按 24 视口绘制，用 width/height 缩放。
 */
import type { SVGProps } from 'react';

type IconProps = SVGProps<SVGSVGElement> & { size?: number };

export const IconTrash = (props: IconProps) => <Base {...props}>
  <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5" />
</Base>;

function Base({ size = 20, children, ...rest }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...rest}
    >
      {children}
    </svg>
  );
}

/** 书本 —— 智慧学习 */
export const IconBook = (props: IconProps) => (
  <Base {...props}>
    <path d="M4 5.5A1.5 1.5 0 0 1 5.5 4H10a2 2 0 0 1 2 2v13a1.6 1.6 0 0 0-1.6-1.5H5.5A1.5 1.5 0 0 1 4 16V5.5Z" />
    <path d="M20 5.5A1.5 1.5 0 0 0 18.5 4H14a2 2 0 0 0-2 2v13a1.6 1.6 0 0 1 1.6-1.5h4.9A1.5 1.5 0 0 0 20 16V5.5Z" />
  </Base>
);

/** 人物 —— 便捷生活 / 校园生活 */
export const IconUsers = (props: IconProps) => (
  <Base {...props}>
    <circle cx="9" cy="8" r="3.2" />
    <path d="M3.5 19.5a5.5 5.5 0 0 1 11 0" />
    <path d="M16.5 5.6a3.2 3.2 0 0 1 0 5.8" />
    <path d="M18 14.6a5.5 5.5 0 0 1 2.5 4.4" />
  </Base>
);

/** 柱状图 —— 成长陪伴 / 更高追求 */
export const IconGrowth = (props: IconProps) => (
  <Base {...props}>
    <path d="M4 20h16" />
    <path d="M7 20v-6" />
    <path d="M12 20V8" />
    <path d="M17 20v-9" />
  </Base>
);

/** 上线帽 —— 学业提升 */
export const IconCap = (props: IconProps) => (
  <Base {...props}>
    <path d="M2.5 8.5 12 4.2l9.5 4.3-9.5 4.3L2.5 8.5Z" />
    <path d="M6.5 10.6v4.9c0 1.5 2.5 2.8 5.5 2.8s5.5-1.3 5.5-2.8v-4.9" />
    <path d="M21.5 8.5v5" />
  </Base>
);

/** 闪电 —— 便捷高效 */
export const IconBolt = (props: IconProps) => (
  <Base {...props}>
    <path d="M13.2 2.5 4.8 13.4h5.6l-.6 8.1 8.4-10.9h-5.6l.6-8.1Z" />
  </Base>
);

/** 网格 —— 校园服务 */
export const IconGrid = (props: IconProps) => (
  <Base {...props}>
    <rect x="3.5" y="3.5" width="7" height="7" rx="1.6" />
    <rect x="13.5" y="3.5" width="7" height="7" rx="1.6" />
    <rect x="3.5" y="13.5" width="7" height="7" rx="1.6" />
    <rect x="13.5" y="13.5" width="7" height="7" rx="1.6" />
  </Base>
);


/** 勾选 —— 勾选框 */
export const IconCheck = (props: IconProps) => (
  <Base {...props}>
    <path d="m5 12.5 4.5 4.5L19 7" />
  </Base>
);

/** 眼睛 / 眼睛关闭 —— 密码可见切换 */
export const IconEye = (props: IconProps) => (
  <Base {...props}>
    <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
    <circle cx="12" cy="12" r="3" />
  </Base>
);

export const IconEyeOff = (props: IconProps) => (
  <Base {...props}>
    <path d="M3 3l18 18" />
    <path d="M10.6 6.1A9.6 9.6 0 0 1 12 6c6 0 9.5 6 9.5 6a17 17 0 0 1-3.3 3.9" />
    <path d="M6.4 8.1A17.6 17.6 0 0 0 2.5 12S6 18 12 18a9.3 9.3 0 0 0 3.6-.7" />
    <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
  </Base>
);

/** 锁 —— 密码 */
export const IconLock = (props: IconProps) => (
  <Base {...props}>
    <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
    <path d="M8 10.5V7.8a4 4 0 0 1 8 0v2.7" />
    <path d="M12 14.2v2.3" />
  </Base>
);

/** 钥匙 —— 学号 */
export const IconKey = (props: IconProps) => (
  <Base {...props}>
    <circle cx="8" cy="12" r="3.6" />
    <path d="M11.6 12H21" />
    <path d="M17.5 12v3.2" />
    <path d="M14.6 12v2.2" />
  </Base>
);

/** 邮件 */
export const IconMail = (props: IconProps) => (
  <Base {...props}>
    <rect x="2.8" y="5" width="18.4" height="14" rx="2.2" />
    <path d="m3.4 7 7.5 5.4a2 2 0 0 0 2.2 0L20.6 7" />
  </Base>
);

/** 手机 */
export const IconPhone = (props: IconProps) => (
  <Base {...props}>
    <rect x="6.5" y="2.5" width="11" height="19" rx="2.6" />
    <path d="M10.5 5.6h3" />
    <path d="M12 18.4h.01" />
  </Base>
);

/** 用户 —— 姓名 */
export const IconCampus = (props: IconProps) => (
  <Base {...props}>
    <path d="m3 8 9-5 9 5H3Zm2 2v8m5-8v8m4-8v8m5-8v8M3 18h18M2 21h20" />
  </Base>
);

export const IconUser = (props: IconProps) => (
  <Base {...props}>
    <circle cx="12" cy="8" r="3.6" />
    <path d="M4.5 20a7.5 7.5 0 0 1 15 0" />
  </Base>
);



/** 箭头左 */
export const IconArrowLeft = (props: IconProps) => (
  <Base {...props}>
    <path d="M19 12H5" />
    <path d="m11 6-6 6 6 6" />
  </Base>
);

export const IconHome = (props: IconProps) => (
  <Base {...props}><path d="m3 10 9-7 9 7v10H3Z" /><path d="M9 20v-7h6v7" /></Base>
);
export const IconCalendar = (props: IconProps) => (
  <Base {...props}><rect x="3" y="5" width="18" height="16" rx="2" /><path d="M7 3v4m10-4v4M3 10h18m-13 4h2m4 0h2m-8 4h2" /></Base>
);
export const IconTasks = (props: IconProps) => (
  <Base {...props}><rect x="4" y="4" width="16" height="17" rx="2" /><path d="m8 10 2 2 5-5M8 16h8" /></Base>
);
export const IconFolder = (props: IconProps) => (
  <Base {...props}><path d="M3 7V5a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z" /><path d="M3 10h18" /></Base>
);
export const IconMegaphone = (props: IconProps) => (
  <Base {...props}><path d="m14 5 7-3v16l-7-3H5a3 3 0 0 1-3-3V8a3 3 0 0 1 3-3Z" /><path d="M14 5v10M6 15l2 6h4l-2-6" /></Base>
);
export const IconWallet = (props: IconProps) => (
  <Base {...props}><rect x="3" y="5" width="18" height="15" rx="2" /><path d="M3 8V5l14-3v3m4 6h-6v5h6m-3-2.5h.01" /></Base>
);
export const IconJournal = (props: IconProps) => (
  <Base {...props}><path d="M20 13v7H4V4h9m1 4 5-5 2 2-5 5-3 1Z" /><path d="M8 14h3m-3 3h8" /></Base>
);
export const IconRobot = (props: IconProps) => (
  <Base {...props}><rect x="3" y="6" width="18" height="15" rx="6" /><path d="M12 3v3M8 12h.01M16 12h.01m-7 4h6M1 12v4m22-4v4" /></Base>
);
export const IconSettings = (props: IconProps) => (
  <Base {...props}><path d="m9 3 6 0 1 3 3 1 2 5-2 5-3 1-1 3H9l-1-3-3-1-2-5 2-5 3-1Z" /><circle cx="12" cy="12" r="3" /></Base>
);
export const IconSearch = (props: IconProps) => (
  <Base {...props}><circle cx="10.5" cy="10.5" r="6.5" /><path d="m16 16 5 5" /></Base>
);
export const IconPlus = (props: IconProps) => (
  <Base {...props}><path d="M12 4v16M4 12h16" /></Base>
);
export const IconBell = (props: IconProps) => (
  <Base {...props}><path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M9 21h6" /></Base>
);
export const IconChevronDown = (props: IconProps) => (
  <Base {...props}><path d="m6 9 6 6 6-6" /></Base>
);
export const IconArrowRight = (props: IconProps) => (
  <Base {...props}><path d="M5 12h14m-6-6 6 6-6 6" /></Base>
);
export const IconMenu = (props: IconProps) => (
  <Base {...props}><path d="M4 6h16M4 12h16M4 18h16" /></Base>
);
export const IconClose = (props: IconProps) => (
  <Base {...props}><path d="m6 6 12 12M6 18 18 6" /></Base>
);
export const IconLogOut = (props: IconProps) => (
  <Base {...props}><path d="M9 4H4v16h5m-1-8h13m-5-5 5 5-5 5" /></Base>
);
export const IconMic = (props: IconProps) => (
  <Base {...props}><rect x="9" y="2" width="6" height="13" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8" /></Base>
);

