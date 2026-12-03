'use strict';
/*
 * 团队驾驶舱数据层预览（只读）。
 *
 * 用法：
 *   node scripts/radar-preview.js --project D:/01_Projects/Active/ai-pet
 *   node scripts/radar-preview.js --project D:/01_Projects/Active/ai-pet --json
 *   node scripts/radar-preview.js --project <项目> --user-data <验收台账目录>
 *
 * 打印首屏一句话、六泳道计数和每泳道前 5 条（id/标题/宿主/最后动作/落地状态），
 * 用于人工核对。不写 .team/**、不写台账、不调用任何写状态的 team 命令。
 */

const path = require('node:path');
const os = require('node:os');
const { readRadar } = require('../src/main/team-radar');

function argValue(argv, name) {
  const index = argv.indexOf(name);
  if (index === -1) return '';
  const value = argv[index + 1];
  return typeof value === 'string' && !value.startsWith('--') ? value : '';
}

function defaultUserData() {
  if (process.platform === 'win32' && process.env.APPDATA) return path.join(process.env.APPDATA, 'AI 桌宠');
  return path.join(os.homedir(), '.ai-pet');
}

const LANDED_LABELS = {
  ancestor: '已合入 main',
  content: '内容已进 main',
  unknown: '落地未知',
};

function landedLabel(landed) {
  if (landed === false) return '未合入';
  return LANDED_LABELS[landed] || '落地未知';
}

function clock(at) {
  if (!at) return '还没有运行记录';
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return at;
  const minutes = Math.max(0, Math.round((Date.now() - ms) / 60000));
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.round(minutes / 60);
  if (hours < 48) return hours + ' 小时前';
  return Math.round(hours / 24) + ' 天前';
}

function cell(value, width) {
  const text = String(value === null || value === undefined ? '' : value);
  return text.length > width ? text.slice(0, Math.max(0, width - 1)) + '…' : text;
}

function printLane(lane) {
  const head = `${lane.label}（${lane.items.length}）`;
  console.log('\n' + head);
  if (!lane.items.length) {
    console.log('  （空）');
    return;
  }
  for (const item of lane.items.slice(0, 5)) {
    const host = item.hostLabel || item.host || '未记录';
    const action = item.summary || clock(item.lastActivityAt);
    const badges = item.badges && item.badges.length ? ' [' + item.badges.join(' · ') + ']' : '';
    console.log(`  ${cell(item.id, 10)} ${cell(item.title, 26)} ${cell(host, 16)} ${cell(action, 34)} ${landedLabel(item.landed)}${badges}`);
  }
  if (lane.items.length > 5) console.log(`  …还有 ${lane.items.length - 5} 条`);
}

async function main() {
  const project = argValue(process.argv, '--project');
  if (!project || !path.isAbsolute(project)) {
    console.error('用法：node scripts/radar-preview.js --project <项目绝对路径> [--json]');
    process.exitCode = 1;
    return;
  }
  const userDataDir = argValue(process.argv, '--user-data') || defaultUserData();
  const radar = await readRadar({ projectRoot: project, userDataDir, fresh: true });
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(radar, null, 2));
    return;
  }
  console.log(`${radar.project.name} · 现在 ${radar.live.length} 个 Agent 在干 · ${radar.counts.confirm} 项等你确认`);
  console.log(`数据源：PM ${radar.sources.pm} · 旧板 ${radar.sources.legacy} · git ${radar.sources.git}` +
    ` · Claude ${radar.sources.claude || 'missing'}` +
    `　泳道计数：${radar.lanes.map((lane) => lane.label + ' ' + lane.items.length).join(' · ')}`);
  for (const lane of radar.lanes) printLane(lane);
  if (radar.external && radar.external.length) {
    console.log(`\n外部执行会话（${radar.external.length}）`);
    for (const item of radar.external.slice(0, 8)) {
      const tickets = item.tickets && item.tickets.length
        ? item.tickets.map((ticket) => ticket.id + '（' + ticket.status + '）').join(',') : '未关联工单';
      console.log(`  ${cell(item.hostLabel || item.host, 14)} ${cell(item.projectName, 18)} ${cell(item.title, 30)} ` +
        `${cell(clock(item.lastActivityAt), 12)} ${cell(tickets, 30)}${item.active ? ' 活跃' : item.stale ? ' 已过期' : ''}`);
    }
  }
  console.log(`\n工作树 ${radar.worktrees.summary.total} 棵：进行中 ${radar.worktrees.summary.active} · 已落地可清理 ${radar.worktrees.summary.cleanable}` +
    ` · 构建临时 ${radar.worktrees.summary.scratch} · 无主 ${radar.worktrees.summary.orphan}`);
  if (radar.attention.length) {
    console.log(`需要留意：${radar.attention.slice(0, 5).map((item) => item.id + ' ' + item.summary).join('；')}`);
  }
  console.log('\n只读预览，没有写入任何状态。');
}

main().catch((error) => {
  console.error('雷达预览失败：' + (error && error.message ? error.message : String(error)));
  process.exitCode = 1;
});
