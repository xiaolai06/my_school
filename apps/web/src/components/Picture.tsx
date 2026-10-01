/** Original assets published from UI/access; dimensions and crop rules come from its manifest. */
import { orulinkAssets, type OrulinkAssetKey } from '@/lib/assets';

export type BackgroundKey =
  | 'appHeaderCampus'
  | 'sidebarCampusFooter'
  | 'dashboardHeroCampus'
  | 'authCampus';
export type RobotKey = Extract<OrulinkAssetKey, `robot${string}`>;

const descriptions: Record<OrulinkAssetKey, string> = {
  appHeaderCampus: '校园教学楼与钟楼远景',
  sidebarCampusFooter: '浅淡的校园建筑装饰',
  dashboardHeroCampus: '校园广场与钟楼',
  authCampus: '开阔的校园广场与远景教学楼，天空为认证页面文字留白',
  robotDashboard: '拾光校园 智能伙伴机器人，开心的陪伴姿态',
  robotAssistant: '拾光校园 智能伙伴机器人，倾头欢迎交流',
  robotDevice: '拾光校园 智能伙伴机器人的设备外观',
  robotAuth: '拾光校园 智能伙伴机器人，温和的欢迎姿态',
  robotListening: '拾光校园 智能伙伴机器人，正在聆听',
  robotThinking: '拾光校园 智能伙伴机器人，正在处理信息',
  robotSpeaking: '拾光校园 智能伙伴机器人，正在回复',
};

export function AssetImage({
  name,
  className,
  decorative = false,
  loading = 'eager',
}: {
  name: OrulinkAssetKey;
  className?: string;
  decorative?: boolean;
  loading?: 'eager' | 'lazy';
}) {
  const asset = orulinkAssets[name];
  return (
    <img
      src={`${import.meta.env.BASE_URL}${asset.publicUrl.slice(1)}`}
      alt={decorative ? '' : descriptions[name]}
      className={className}
      width={asset.width}
      height={asset.height}
      style={{ objectFit: asset.objectFit, objectPosition: asset.objectPosition }}
      loading={loading}
      decoding="async"
    />
  );
}

export function BackgroundImage({ name, className }: { name: BackgroundKey; className?: string }) {
  return <AssetImage name={name} className={className} decorative />;
}

export function RobotImage({ robot, className }: { robot: RobotKey; className?: string }) {
  return <AssetImage name={robot} className={className} />;
}
