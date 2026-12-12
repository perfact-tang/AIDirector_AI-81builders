const referenceTag = /<(?:Subject|Picture)\s+(\d+)>/gi;
const castLine = /^出镜参考人物：[^\n]*(?:\n|$)/;
const escapePattern = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function mergeMvShotPrompt(videoPrompt = '', imagePrompt = '') {
  const video = typeof videoPrompt === 'string' ? videoPrompt.trim() : '';
  const image = typeof imagePrompt === 'string' ? imagePrompt.trim() : '';
  if (!image) return video;

  const action = video.replace(castLine, '').trim();
  const composition = image.replace(castLine, '').trim();
  const cast = (video.match(castLine) || image.match(castLine))?.[0]?.trim();
  const parts = action.includes(composition) ? [action]
    : composition.includes(action) ? [composition] : [composition, action];
  return [cast, ...parts].filter(Boolean).join('\n').slice(0, 6000);
}

export function applyMvCast(prompt, cast, { slots = [], roster = slots, limit } = {}) {
  const names = [...new Set(cast.map((person) => person.name))];
  const namedPeople = [...new Set(roster.map((person) => person.name).filter(Boolean))];
  let scene = prompt.replace(castLine, '').trim().replace(referenceTag, (_tag, index) => (
    slots[Number(index) - 1]?.name || '画面主体'
  ));

  if (namedPeople.some((name) => !names.includes(name))) {
    const alternatives = namedPeople.sort((a, b) => b.length - a.length).map((name) => {
      const literal = escapePattern(name);
      return /^[\p{Script=Latin}\d_ -]+$/u.test(name)
        ? `(?<![\\p{Script=Latin}\\p{N}_])${literal}(?![\\p{Script=Latin}\\p{N}_])`
        : literal;
    });
    scene = scene.replace(new RegExp(alternatives.join('|'), 'giu'), (name) => (
      names.some((selected) => selected.toLowerCase() === name.toLowerCase()) ? name : '画面主体'
    ));
  }

  const prefix = names.length ? `出镜参考人物：${names.join('、')}。本镜头中这些人物必须出镜。\n` : '';
  return `${prefix}${scene}`.trim().slice(0, limit);
}

export function sameMvCast(a, b) {
  return a.length === b.length && a.every((id) => b.includes(id));
}

export function mvShotCastIds(shot, legacyCast = []) {
  return Array.isArray(shot?.character_refs) ? shot.character_refs : legacyCast.map((person) => person.character_id);
}
