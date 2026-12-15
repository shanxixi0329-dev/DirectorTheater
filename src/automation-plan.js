'use strict';

// Shared by the desktop form and the runner. One explicit action starts one stage.
(function (root, factory) {
  const plan = factory();
  if (typeof module === 'object' && module.exports) module.exports = plan;
  else root.DirectorAutomationPlan = plan;
})(globalThis, () => {
  const stages = [
    {id:'outline', label:'分集大纲', hint:'按本集原文梳理事件、节奏和结尾'},
    {id:'script', label:'剧本', hint:'依据本集原文和大纲，核对前后衔接'},
    {id:'relationships', label:'人物关系网', series:true, hint:'从各集剧本取证，合并人物和关系'},
    {id:'assets', label:'资产与图片提示词', series:true, hint:'统一角色、场景、道具编号与出场集数'},
    {id:'assetImages', label:'资产自动生图', series:true, hint:'按全剧资产库建一个批次，生成后待目检'},
    {id:'shotlist', label:'分镜', hint:'逐场拆解本集剧本，保留对白与镜头顺序'},
    {id:'storyboard', label:'视频提示词', hint:'依据本集分镜，回对剧本台词与时长'},
    {id:'check', label:'逐集检查', hint:'检查已有剧本、分镜和提示词，保留原稿'},
    {id:'delivery', label:'制作交付', series:true, hint:'汇总分集文稿、关系网、资产和缺项，生成离线 HTML'}
  ];
  const byId = Object.fromEntries(stages.map(s => [s.id, s]));
  function numbers(project, options, stage) {
    const keys = [...new Set((project.episodes || []).map(x => Number(x.number))
      .filter(n => Number.isSafeInteger(n * 2) && n >= 1))].sort((a, b) => a - b);
    if (byId[stage]?.series && keys.length) return keys;
    const {start, end} = options;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end > 9999) return [];
    const parts = new Map();
    for (const key of keys) {
      const base = Math.floor(key);
      if (!parts.has(base)) parts.set(base, []);
      parts.get(base).push(key);
    }
    return Array.from({length:end-start+1}, (_, i) => start+i).flatMap(n => parts.get(n) || [n]);
  }
  return { stages, byId, numbers };
});
