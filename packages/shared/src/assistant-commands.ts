/** Shared command catalog for web shortcuts and server-side interpretation. */
export const ASSISTANT_COMMAND_GROUPS = ['近况与消息','安排与记录','写作与陪伴'] as const;
export const ASSISTANT_COMMANDS = [
  {id:'brief',aliases:['简报'],group:'近况与消息',title:'今日简报',description:'最近安排、逾期任务和今天的提醒',prompt:'给我一份今日简报，先说接下来的安排和需要处理的重要事项，再列出今天的提醒。请查询真实记录并说明未覆盖的来源。'},
  {id:'inbox',aliases:['消息'],group:'近况与消息',title:'我的消息',description:'未读提醒与最近七天的来源消息',prompt:'帮我查看最近七天的个人消息，区分已送达未读提醒和校园来源资讯，列出重要内容、时间和出处；不要自动标记已读。'},
  {id:'readout',aliases:['播报'],group:'近况与消息',title:'播报重要清单',description:'用方便听懂的短句说明重要事项',prompt:'查询今天的重要安排、逾期任务和提醒，按紧急程度整理成适合口播的清单，保留时间地点和截止要求。机器人语音会话中通过现有回答语音播放；网页对话中显示可读的口播稿，不声称设备已经播出。'},
  {id:'important',aliases:['重要'],group:'近况与消息',title:'重要事项',description:'此前逾期、今天截止及高优先级待办',prompt:'查看我的真实待办，整理此前逾期、今天截止以及高优先级的未完成事项，按紧急程度列出；没有截止时间就直说，不把提醒时间当截止时间。'},
  {id:'tomorrow',aliases:['明天'],group:'近况与消息',title:'明日安排',description:'明天的课、日程、待办和提醒',prompt:'查询明天的课程、个人日程、待办和提醒，按时间整理，并说明需要提前准备的真实事项。'},
  {id:'week',aliases:['本周'],group:'近况与消息',title:'本周回顾',description:'本周安排与任务完成情况',prompt:'按上海时间查询本周一到周日的安排和任务完成情况，使用完整统计，区分已完成、待处理与逾期，给出下周可选建议。'},
  {id:'plan',aliases:['规划'],group:'安排与记录',title:'空档规划',description:'查空闲时间，生成具体时间安排',prompt:'帮我按真实日历空档规划安排，先询问我缺少的日期、可用时段、目标和各项目时长，再给具体起止时间。此轮只给建议，不保存。'},
  {id:'schedule',aliases:['日程'],group:'安排与记录',title:'安排日程',description:'检查冲突后保存本人日程，可撤销',prompt:'帮我安排一个个人日程，查已有安排避免冲突；缺少标题或时间只询问必要信息。明确后按个人日程规则保存并提供真实回执、修改与撤销入口。'},
  {id:'task',aliases:['待办'],group:'安排与记录',title:'记个待办',description:'记录要做的事，日期可稍后补',prompt:'帮我记录一项个人待办。'},
  {id:'remind',aliases:['提醒'],group:'安排与记录',title:'设置提醒',description:'支持自然语言时间和周期提醒',prompt:'帮我设置个人提醒，请核实提醒内容、触发时间与渠道，保存后说明实际结果。'},
  {id:'expense',aliases:['记账'],group:'安排与记录',title:'快捷记账',description:'记录本人收支，支持修改与撤销',prompt:'帮我记录一笔本人收入或支出，只登记账本，不发生实际付款。'},
  {id:'note',aliases:['随手记'],group:'安排与记录',title:'随手记录',description:'保存一段想法或生活记录',prompt:'帮我把接下来提供的内容保存为本人随手记，保留原意，不编造经历。'},
  {id:'write',aliases:['写作'],group:'写作与陪伴',title:'帮我写一段',description:'起草消息、请假说明、总结或文案',prompt:'帮我起草一段文字。先确认用途、对象和必要事实，只生成可以复制的正文，不替我发送或发布；没有提供的事实不要编造。'},
  {id:'focus',aliases:['专注'],group:'写作与陪伴',title:'开始专注',description:'创建25分钟个人专注计时',prompt:'帮我开始25分钟的专注计时，名称是专注学习；如果已有运行或暂停的计时，先说明当前状态，不重复创建。'},
  {id:'music',aliases:['音乐'],group:'写作与陪伴',title:'放首音乐',description:'从机器人本地真实曲库选曲播放',prompt:'从机器人本地曲库随便选一首轻松的音乐播放，使用实际播放工具并按设备回执说明状态。'},
  {id:'undo',aliases:['撤销'],group:'安排与记录',title:'撤销刚才的操作',description:'查询最近回执后安全回退',prompt:'查询本对话最近的真实操作回执，撤销最近一项可以撤销的操作；有歧义时只问我想撤销哪一项。'},
] as const;

export function expandAssistantCommand(input: string): string {
  const match = input.trim().match(/^\/([^\s]+)(?:\s+([\s\S]*))?$/u);
  if (!match) return input;
  const command = ASSISTANT_COMMANDS.find(item => item.id === match[1]?.toLowerCase() || (item.aliases as readonly string[]).includes(match[1]!));
  if (!command) return input;
  return command.prompt + (match[2]?.trim() ? `\n用户补充的具体要求（优先于默认示例或可选值）：${match[2].trim()}` : '');
}
