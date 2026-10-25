import type {DeviceStatus} from '@orulink/shared';
import styles from './RobotReadiness.module.css';

export function RobotReadiness({status,error,onRefresh,onManage}:{status:DeviceStatus|null;error?:string|null;onRefresh:()=>void;onManage:()=>void}) {
  const unknown = !status || !!error || status.stale;
  const steps = [
    {label:'本机服务',ready:status?.connector.state==='ready'&&status.runtime.state==='ready',stale:status?.connector.stale||status?.runtime.stale,hint:'双击启动脚本，等待本机连接服务就绪。'},
    {label:'机器人连接',ready:status?.robot.state==='connected',stale:status?.robot.stale,hint:'机器人开机后切换到 Python SDK 模式，再在设备管理连接。'},
    {label:'校园应用',ready:status?.application.state==='ready',stale:status?.application.stale,hint:'在设备管理启动校园应用；失败时查看操作记录。'},
    {label:'账号授权',ready:status?.grant.state==='authorized',stale:false,hint:'在设备管理为当前账号选择需要的摄像头、声音或运动授权。'},
    {label:'功能能力',ready:!!status?.capabilities.some(v=>['advertised','verified'].includes(v.state)),stale:false,hint:'等待设备报告能力；页面会分别检查每个功能所需的授权与能力。'},
  ];
  const blocked = steps.find(v=>unknown||v.stale||!v.ready);
  return <section className={styles.panel} aria-label="设备使用检查"><ol>{steps.map((v,i)=><li key={v.label} data-ready={!unknown&&!v.stale&&v.ready}><span>{i+1}</span><div>{v.label}<small>{unknown||v.stale?'待确认':v.ready?'已就绪':'需处理'}</small></div></li>)}</ol>{blocked?<div className={styles.recovery}><p role="status">{unknown?'状态尚未确认，请刷新后检查设备服务。':blocked.hint}</p><button type="button" onClick={onRefresh}>重新检查</button><button type="button" onClick={onManage}>设备管理</button></div>:<p className={styles.ready}>连接与基础授权已就绪。各功能会在开启前检查所需能力。</p>}</section>;
}
