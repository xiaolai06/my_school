import {
  IconBook, IconCalendar, IconFolder, IconHome, IconJournal, IconMegaphone,
  IconRobot, IconSettings, IconTasks, IconUsers, IconWallet,
} from '@/components/Icons';

export const navigation = [
  { path: '/app', label: '工作台', icon: IconHome, description: '学习、生活与设备信息，一眼掌握。', ready: true },
  { path: '/app/courses', label: '课程与项目', icon: IconBook, description: '管理课程、项目和作业，规划你的学习节奏。', ready: false },
  { path: '/app/tasks', label: '待办与计划', icon: IconTasks, description: '把目标变成清晰的待办，让每一步都有方向。', ready: false },
  { path: '/app/calendar', label: '校园日历', icon: IconCalendar, description: '集中查看课程、活动与个人日程。', ready: false },
  { path: '/app/organizations', label: '社团与组织', icon: IconUsers, description: '发现校园伙伴，参与社团与组织活动。', ready: false },
  { path: '/app/resources', label: '资料与成果', icon: IconFolder, description: '整理学习资料，记录每一次成长与收获。', ready: false },
  { path: '/app/campus', label: '校园信息', icon: IconMegaphone, description: '关注校园通知、活动与办事信息。', ready: false },
  { path: '/app/ledger', label: '生活账本', icon: IconWallet, description: '记录日常收支，让校园生活更有计划。', ready: false },
  { path: '/app/diary', label: '生活日记', icon: IconJournal, description: '留住校园生活里的想法与美好瞬间。', ready: false },
  { path: '/app/assistant', label: 'AI 助手', icon: IconRobot, description: '学习、生活与成长中的智能伙伴。', ready: false },
  { path: '/app/devices', label: '设备绑定', icon: IconSettings, description: '查看机器人连接情况，管理设备与授权。', ready: false },
] as const;

export function currentNavigation(pathname: string) {
  return navigation.find((item) => item.path === pathname || (item.path !== '/app' && pathname.startsWith(`${item.path}/`)));
}
