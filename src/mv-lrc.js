export function formatClock(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const m = String(Math.floor(safe / 60)).padStart(2, '0');
  const s = String(safe % 60).padStart(2, '0');
  return `${m}:${s}`;
}

function parseShotClock(value) {
  const match = /^(\d{1,3}):([0-5]\d)(?:\.(\d{1,3}))?$/.exec(value?.trim());
  if (!match) return undefined;
  const [, minutes, seconds, fraction = '0'] = match;
  return Number(minutes) * 60 + Number(seconds) + Number(`0.${fraction}`);
}

export function formatVoiceLrc(shots) {
  const lines = [];
  let nextStart = 0;

  for (const { timestamp, seconds, text } of shots) {
    const [startClock, endClock] = (timestamp ?? '').split(/[-–—]/);
    const start = parseShotClock(startClock) ?? nextStart;
    const end = parseShotClock(endClock);
    const duration = Number.isFinite(seconds) && seconds > 0 ? seconds : 5;
    nextStart = end > start ? end : start + duration;

    if (!text) continue;
    const centiseconds = Math.round(start * 100);
    const fraction = String(centiseconds % 100).padStart(2, '0');
    lines.push(`[${formatClock(centiseconds / 100)}.${fraction}]${text.replace(/\s*[\r\n]+\s*/g, ' ')}`);
  }

  return lines.length ? `${lines.join('\n')}\n` : '';
}

const singerNames = { male: '男声', female: '女声', duet: '合唱' };
const singerMarkers = new Map([
  ['male', /^(?:男|男[声聲]|男生|男唱|男主唱|男主|男性|male(?: vocal| voice)?|man|m|男パート)$/i],
  ['female', /^(?:女|女[声聲]|女生|女唱|女主唱|女主|女性|female(?: vocal| voice)?|woman|f|女パート)$/i],
  ['duet', /^(?:合|合唱|[齐齊]唱|男女(?:合唱)?|男女[声聲]|男女[对對]唱|[双雙]人|duet|both(?: vocals?)?|together|コーラス)$/i],
]);

function readSinger(label) {
  const normalized = label.normalize('NFKC').trim();
  for (const [singer, pattern] of singerMarkers) {
    if (pattern.test(normalized)) return singer;
  }
  return '';
}

export function parseLrc(rawText = '') {
  const meta = { title: '', artist: '', album: '' };
  const lines = [];
  const untimedLines = [];
  if (typeof rawText !== 'string' || !rawText.trim()) return { meta, lines, untimedLines };

  const metaRegex = /^\s*\[(ti|ar|al):([^\]]*)\]\s*$/i;
  const timeTagRegex = /\[(\d{1,3}):(\d{2})(?:[.:](\d{1,3}))?\]/g;
  const leadingTag = /^(?:\[([^\]]+)\]|［([^］]+)］|【([^】]+)】|\(([^)]+)\)|（([^）]+)）)\s*/;
  let activeSinger = '';

  for (const rawLine of rawText.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;

    const metaMatch = trimmed.match(metaRegex);
    if (metaMatch) {
      const key = metaMatch[1].toLowerCase();
      const val = metaMatch[2].trim();
      if (key === 'ti') meta.title = val;
      if (key === 'ar') meta.artist = val;
      if (key === 'al') meta.album = val;
      continue;
    }

    const timestamps = [];
    let match;
    timeTagRegex.lastIndex = 0;
    while ((match = timeTagRegex.exec(trimmed)) !== null) {
      const minutes = Number(match[1]);
      const seconds = Number(match[2]);
      const fracRaw = match[3] || '0';
      const frac = Number(fracRaw) / Math.pow(10, fracRaw.length);
      timestamps.push(minutes * 60 + seconds + frac);
    }

    let body = trimmed.replace(timeTagRegex, '').trim();
    let section = '';
    let singer = '';
    let tag;
    while ((tag = body.match(leadingTag))) {
      const label = tag.slice(1).find(Boolean).trim();
      const directRole = readSinger(label);
      const sectionRole = label.match(/^(.+?)[：:–—-]\s*(.+)$/);
      const part = directRole || (sectionRole && readSinger(sectionRole[2]));
      if (part) {
        singer = part;
        if (!directRole) section = sectionRole[1].trim();
      } else if (!section) {
        section = label;
      }
      body = body.slice(tag[0].length).trim();
    }
    const prefix = body.match(/^([^:：]{1,22})\s*[:：]\s*/);
    const prefixSinger = readSinger(prefix?.[1] || body);
    if (prefixSinger) {
      singer = prefixSinger;
      body = prefix ? body.slice(prefix[0].length).trim() : '';
    }
    if (section) activeSinger = singer;
    if (singer && !body) activeSinger = singer;
    const part = singer || activeSinger;
    if (!timestamps.length) {
      if (body) untimedLines.push({ text: body, ...(part ? { singer: part } : {}) });
      continue;
    }

    for (const time of timestamps) {
      lines.push({ time, text: body, section, ...(part ? { singer: part } : {}) });
    }
  }

  lines.sort((a, b) => a.time - b.time);
  return { meta, lines, untimedLines };
}

export function buildMvSlices({ durationSeconds, pace = 5, lrcLines = [] }) {
  const safePace = pace === 10 ? 10 : 5;
  const safeDuration = Math.max(safePace, Number(durationSeconds) || safePace);
  const count = Math.max(1, Math.ceil(safeDuration / safePace));
  const slices = [];
  let activeSection = 'Intro';
  const lyricTimeline = new Map();
  let lineEnd = safeDuration;
  for (let i = lrcLines.length - 1; i >= 0; i--) {
    const line = lrcLines[i];
    if (lrcLines[i + 1]?.time > line.time) lineEnd = lrcLines[i + 1].time;
    lyricTimeline.set(line, lineEnd);
  }

  for (let i = 0; i < count; i++) {
    const start = i * safePace;
    const end = (i + 1) * safePace;
    const matched = lrcLines.filter((line) => line.time >= start - 0.05 && line.time < end - 0.05);

    const foundSection = matched.find((line) => line.section)?.section;
    if (foundSection) {
      activeSection = foundSection;
    } else if (i === count - 1 && !matched.length) {
      activeSection = 'Outro';
    }

    const lyricLines = lrcLines.flatMap((line) => {
      const until = lyricTimeline.get(line);
      if (!line.text || /^finish$/i.test(line.text) || line.time >= end || until <= start) return [];
      return [{
        start: Math.max(line.time, start) - start,
        end: Math.min(until, end) - start,
        text: line.text,
        singer: singerNames[line.singer] || '',
      }];
    });
    const lyricText = lyricLines.map(({ singer, text }) => singer ? `${singer}：${text}` : text).join(' / ');

    slices.push({
      index: i,
      shotId: `MV-${String(i + 1).padStart(3, '0')}`,
      start,
      end,
      duration: safePace,
      timestamp: `${formatClock(start)} - ${formatClock(end)}`,
      section: activeSection,
      lyrics: lyricText || '[纯音乐 / 间奏]',
      hasLyrics: Boolean(lyricText),
      lyricLines,
    });
  }

  return slices;
}
