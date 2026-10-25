import {
  IconBook, IconCalendar, IconFolder, IconHome, IconJournal, IconMegaphone,
  IconRobot, IconSettings, IconTasks, IconUsers, IconWallet,
} from '@/components/Icons';

export const navigation = [
  { path: '/app', label: '工作台', icon: IconHome, motto: '在校园，遇见更好的自己', description: '学习、生活与设备信息，一眼掌握。', ready: true },
  { path: '/app/courses', label: '课程与项目', icon: IconBook, motto: '学有所思，行有所获', description: '管理课程、项目和作业，规划你的学习节奏。', ready: true },
  { path: '/app/tasks', label: '待办与计划', icon: IconTasks, motto: '心有方向，步履有光', description: '把目标变成清晰的待办，让每一步都有方向。', ready: true },
  { path: '/app/calendar', label: '校园日历', icon: IconCalendar, motto: '珍惜此刻，不负时光', description: '集中查看课程、活动与个人日程。', ready: true },
  { path: '/app/organizations', label: '社团与组织', icon: IconUsers, motto: '志趣相逢，共赴热爱', description: '发现校园伙伴，参与社团与组织活动。', ready: true },
  { path: '/app/resources', label: '资料与成果', icon: IconFolder, motto: '积累点滴，见证成长', description: '整理本地资料信息，珍藏成果与有价值的链接。', ready: true },
  { path: '/app/campus', label: '校园信息', icon: IconMegaphone, motto: '校园有声，美好如约', description: '今日简报、提醒、可信消息订阅与学习陪伴。', ready: true },
  { path: '/app/ledger', label: '生活账本', icon: IconWallet, motto: '细数日常，从容生活', description: '记录日常收支，让校园生活更有计划。', ready: true },
  { path: '/app/diary', label: '生活日记', icon: IconJournal, motto: '落笔日常，珍藏时光', description: '留住校园生活里的想法与美好瞬间。', ready: true },
  { path: '/app/assistant', label: 'AI 助手', icon: IconRobot, motto: '灵感相伴，探索不止', description: '查询学习与生活记录，核对并保存操作，支持自定义模型。', ready: true },
  { path: '/app/devices', label: '设备绑定', icon: IconSettings, motto: '连接此刻，陪伴常在', description: '配对机器人、管理账号授权，使用基础动作与语音。', ready: true },
] as const;

export function currentNavigation(pathname: string) {
  return navigation.find((item) => item.path === pathname || (item.path !== '/app' && pathname.startsWith(`${item.path}/`)));
}
