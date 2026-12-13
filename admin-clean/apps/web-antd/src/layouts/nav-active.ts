/** 侧栏选中项解析：按最长前缀匹配，避免 /review 吃掉 /review/trash 之外的路径，也避免子页丢选中。 */
export function activeNavTarget(targets: string[], path: string): null | string {
  let best: null | string = null;
  for (const raw of targets) {
    const target = raw.split('?')[0] ?? '';
    if (!target) continue;
    const hit = target === '/' ? path === '/' : path === target || path.startsWith(`${target}/`);
    if (!hit) continue;
    if (best === null || target.length > best.split('?')[0]!.length) best = raw;
  }
  return best;
}
