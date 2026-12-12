import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import { VISUAL_STYLES, VISUAL_STYLE_IDS } from '../src/visual-styles.js';
import { briefText } from './director.js';
import { validateAppProject } from '../src/project-contract.js';
import { compileVideoPrompt } from '../src/compiled-video-prompt.js';
import { parseLrc, buildMvSlices, formatVoiceLrc } from '../src/mv-lrc.js';
import { applyMvCast, mergeMvShotPrompt } from '../src/mv-cast.js';
import { mvRouter, extractJsonObjects } from './mv.js';
import { mediaTool, decodedAudioDuration } from './media-tools.js';

const template = JSON.parse(await readFile(new URL('../skills/direct-h3-storyboards/assets/app-project-template.json', import.meta.url)));

test('at least 9 visual styles are registered and included in briefText with narration and anti-duplication guidance', () => {
  assert.ok(VISUAL_STYLES.length >= 9);
  for (const id of ['realistic-3d', 'anime', '2.5d', 'cyberpunk', 'ink-wash', 'pixar-clay', 'oil-painting', 'watercolor', 'film-noir']) {
    assert.ok(VISUAL_STYLE_IDS.includes(id), `missing style ${id}`);
    const text = briefText({ style: id, pace: 5, content: '测试故事' });
    assert.match(text, /narration-style\.md/);
    assert.match(text, /严禁重复/);
  }
});

test('validateAppProject checkVariety rejects consecutive duplicate prompts and excessive continuity', () => {
  const data = structuredClone(template);
  const s1 = data.project.storyboard[0].mvinfo[0];
  s1.image_prompt = '深夜昏暗书房中景，主角站在书桌前翻开笔记本，左上方冷白台灯光照射桌面。';
  s1.video_prompt = '中景镜头缓慢推近，主角双手翻开书桌上的笔记本，眉头微皱开始阅读。';
  const s2 = structuredClone(s1);
  s2.shot_id = 'SHOT-002';
  data.project.storyboard[0].mvinfo.push(s2);

  const errors = validateAppProject(data, { pace: 5, checkVariety: true });
  assert.ok(errors.some((e) => e.includes('image_prompt') && e.includes('高度重复')));
  assert.ok(errors.some((e) => e.includes('video_prompt') && e.includes('高度重复')));

  // Distinct second shot passes
  s2.image_prompt = '高角度俯拍企业档案大厅，发光数据光带在成排书架之间穿梭，空间开阔明亮。';
  s2.video_prompt = '【硬切新场景】俯拍镜头向前俯冲，青蓝光带顺着档案架迅速汇聚到中央终端，点亮检索结果。';
  assert.deepEqual(validateAppProject(data, { pace: 5, checkVariety: true }), []);

  // SHOT-001 cannot use_previous_frame
  s1.generation_plan.use_previous_frame = true;
  assert.ok(validateAppProject(data, { pace: 5, checkVariety: true }).some((e) => e.includes('首个镜头不能启用')));
});

test('compileVideoPrompt prevents tail-frame freeze and supports music MV audio mode', () => {
  const cont = compileVideoPrompt({
    prompt: '主角转身推开天台铁门，镜头拉远展现霓虹雨夜城市。',
    firstPrompt: '天台开阔远景，雨滴在霓虹光中反光。',
    characters: [{ name: 'Nova' }],
    image: 'data:image/jpeg;base64,AA==',
    continuity: { sourceIndex: 0 },
    audioMode: 'music',
  });
  assert.match(cont, /仅作为本镜头 0\.00 秒起始衔接参考/);
  assert.match(cont, /禁止停留在上一帧静止画面/);
  assert.match(cont, /音乐 MV 的原曲切片/);
  assert.match(cont, /故事与画面严格遵循本镜头的文字提示/);
  const unified = compileVideoPrompt({ prompt: '室内全景推向在演唱的主角', firstPrompt: '', audioMode: 'music' });
  assert.match(unified, /只有正在演唱的表演者对口型/);
  assert.doesNotMatch(unified, /构图补充|按场景设计/);
});

test('voice LRC exports current dialogue on the storyboard timeline', () => {
  const lrc = formatVoiceLrc([
    { timestamp: '00:00 - 00:05', seconds: 5, text: '编辑后的台词。\r\nこんにちは。' },
    { timestamp: '00:05 – 00:12.50', seconds: 7, text: '' },
    { seconds: 4, text: '下一段。' },
    { timestamp: '01:00.25 - 01:05', seconds: 5, text: 'Final line.' },
  ]);
  assert.equal(lrc, '[00:00.00]编辑后的台词。 こんにちは。\n[00:12.50]下一段。\n[01:00.25]Final line.\n');
  assert.deepEqual(parseLrc(lrc).lines.map(({ time }) => time), [0, 12.5, 60.25]);
  assert.equal(formatVoiceLrc([{ timestamp: '00:00 - 00:05', text: '' }]), '');
});

test('parseLrc and buildMvSlices align timestamped lyrics to 5s and 10s slices', () => {
  const sample = `[ti:Night Drive]
[ar:Nova]
[00:00.00][Intro]
[00:06.50][Verse 1]Rain on the neon glass
[00:11.20]Chasing the midnight train
[00:22.00][Chorus]We fly above the skyline`;
  const parsed = parseLrc(sample);
  assert.equal(parsed.meta.title, 'Night Drive');
  assert.equal(parsed.meta.artist, 'Nova');
  assert.equal(parsed.lines.length, 4);

  const slices5 = buildMvSlices({ durationSeconds: 26, pace: 5, lrcLines: parsed.lines });
  assert.equal(slices5.length, 6);
  assert.equal(slices5[0].lyrics, '[纯音乐 / 间奏]');
  assert.equal(slices5[1].section, 'Verse 1');
  assert.match(slices5[1].lyrics, /Rain on the neon glass/);
  assert.match(slices5[2].lyrics, /Chasing the midnight train/);
  assert.equal(slices5[4].section, 'Chorus');
  assert.match(slices5[4].lyrics, /We fly above the skyline/);

  const slices10 = buildMvSlices({ durationSeconds: 26, pace: 10, lrcLines: parsed.lines });
  assert.equal(slices10.length, 3);
  assert.match(slices10[0].lyrics, /Rain on the neon glass/);
});

test('extractJsonObjects parses streamed NDJSON across arbitrary chunk splits', () => {
  const chunk1 = '{"type":"story","title":"雨夜"} \n {"type":"shot","index":0,"video_pro';
  const r1 = extractJsonObjects(chunk1);
  assert.equal(r1.objects.length, 1);
  assert.equal(r1.objects[0].title, '雨夜');

  const chunk2 = r1.rest + 'mpt":"推进镜头"}';
  const r2 = extractJsonObjects(chunk2);
  assert.equal(r2.objects.length, 1);
  assert.equal(r2.objects[0].index, 0);
});

test('LRC keeps individual singing parts and carries a line across slice boundaries', () => {
  const parsed = parseLrc(`
    [ti:合唱曲]
    [00:00.50][Verse 1][男] 男声第一句
    [00:04.00]女声：唱到下一镜
    [00:07.50]（Duet）两人唱
    [00:11.00][Chorus]声部未注明
    [00:12.50]finish
    [Female]
    一句没有时间戳的歌词
  `);
  assert.deepEqual(parsed.lines.slice(0, 4).map(({ section, singer }) => [section, singer]), [
    ['Verse 1', 'male'], ['', 'female'], ['', 'duet'], ['Chorus', undefined],
  ]);
  assert.deepEqual(parsed.untimedLines, [{ singer: 'female', text: '一句没有时间戳的歌词' }]);
  const slices = buildMvSlices({ durationSeconds: 15, pace: 5, lrcLines: parsed.lines });
  assert.deepEqual(slices[0].lyricLines.map(({ start, end, singer }) => [start, end, singer]), [[0.5, 4, '男声'], [4, 5, '女声']]);
  assert.deepEqual(slices[1].lyricLines.map(({ start, end, singer }) => [start, end, singer]), [[0, 2.5, '女声'], [2.5, 5, '合唱']]);
  assert.match(slices[1].lyrics, /女声：唱到下一镜/);
  assert.equal(slices[2].lyricLines.at(-1).singer, '');
});

test('MV streaming enforces mandatory cast and exact per-shot overrides, including missing model shots', async () => {
  const prevKey = process.env.AIAND_API_KEY;
  process.env.AIAND_API_KEY = 'test-key';
  const nova = { character_id: 'CHAR-NOVA', name: 'Nova', prompt: '机能外套' };
  const kai = { character_id: 'CHAR-KAITO', name: '海斗' };
  let batchPrompt;
  const mockStream = async (_url, options) => {
    batchPrompt = JSON.parse(options.body).messages[1].content;
    const output = [
      { type: 'shot', index: 0, character_refs: [], image_prompt: '远处是并排的车厢。', video_prompt: '镜头沿车厢向前推进。' },
      { type: 'shot', index: 1, character_refs: [nova.character_id], image_prompt: 'Nova站在窗边。', video_prompt: '跟随<Subject 1>转身。', use_previous_frame: true },
      { type: 'shot', index: 2, character_refs: [nova.character_id], image_prompt: 'Nova走向闸门。', video_prompt: '<Subject 1>离开站台。', use_previous_frame: true },
    ].map((row) => JSON.stringify(row)).join('\n');
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: output } }] })}\n\ndata: [DONE]\n\n`);
  };
  const app = express();
  app.use('/api/mv', mvRouter({ request: mockStream }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/mv/script-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        characters: [nova, kai],
        requiredCharacterIds: [nova.character_id],
        shotCastOverrides: { 1: [kai.character_id], 2: [] },
        slices: buildMvSlices({ durationSeconds: 20, pace: 5, lrcLines: [] }),
      }),
    });
    assert.equal(response.status, 200);
    const stream = await response.text();
    assert.match(stream, /event: done/);
    const shots = [...stream.matchAll(/event: shot\ndata: (.+)/g)].map(([, data]) => JSON.parse(data));
    assert.deepEqual(shots.map((shot) => shot.character_refs), [[nova.character_id], [kai.character_id], [], [nova.character_id]]);
    assert.match(batchPrompt, /默认每镜必用的人物 ID：\["CHAR-NOVA"\]/);
    assert.match(batchPrompt, /index=2 .*固定出镜 ID=\[\]/);
    assert(shots.every((shot) => !('image_prompt' in shot)));
    assert.match(shots[0].video_prompt, /出镜参考人物：Nova.*\n远处是并排的车厢。\n镜头沿车厢向前推进。/);
    assert.match(shots[1].video_prompt, /出镜参考人物：海斗/);
    assert.doesNotMatch(shots[1].video_prompt, /Nova|<Subject/);
    assert.doesNotMatch(shots[2].video_prompt, /Nova|海斗|<Subject/);
    assert.match(shots[3].video_prompt, /出镜参考人物：Nova/);
    assert.equal(mergeMvShotPrompt(shots[0].video_prompt, '远处是并排的车厢。'), shots[0].video_prompt);
    assert.equal(shots[1].use_previous_frame, false);
    const recast = applyMvCast(shots[1].video_prompt, [nova], { slots: [kai], roster: [nova, kai] });
    assert.match(recast, /出镜参考人物：Nova/);
    assert.doesNotMatch(recast, /海斗/);
  } finally {
    if (prevKey === undefined) delete process.env.AIAND_API_KEY;
    else process.env.AIAND_API_KEY = prevKey;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MV batches use the current brief and lyric roles without applying legacy visual presets', async () => {
  const prevKey = process.env.AIAND_API_KEY;
  process.env.AIAND_API_KEY = 'test-key';
  const messages = [];
  const app = express();
  app.use('/api/mv', mvRouter({ request: async (_url, options) => {
    messages.push(...JSON.parse(options.body).messages.map((message) => message.content));
    return new Response('data: [DONE]\n\n');
  } }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const legacyFields = {
    visualStyle: 'cyberpunk',
    genre: 'rnb',
    title: '午夜之城',
    artist: '霓虹歌手',
    story: { title: '上一版的雨夜故事' },
    previousShot: { video_prompt: '旧分镜的雨水路面' },
    characters: [{ character_id: 'CHAR-NOVA', name: '夜行艺人', role: '夜行角色设定', prompt: '暴雨中穿过街巷' }],
    slices: Array.from({ length: 21 }, (_, index) => ({ index, shotId: '旧镜头名', timestamp: '午夜时间戳', section: '深夜段落', lyrics: '雨滴砸在玻璃上' })),
  };
  const unrelated = /雨夜|午夜|霓虹|夜行|暴雨|旧镜头名|旧分镜|深夜段落|雨滴|cyberpunk|rnb/;
  async function generate(inspiration, slices = legacyFields.slices, lrcText) {
    messages.length = 0;
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/mv/script-stream`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...legacyFields, inspiration, slices, lrcText }),
    });
    assert.equal(response.status, 200);
    return response.text();
  }

  try {
    const sunny = await generate('正午的白色海岸', legacyFields.slices, '[ti:午夜歌名]\n[00:00.00][男]男声第一句\n[00:02.50][女]女声回应\n[01:41.00][合唱]结尾同唱\n合唱：无时间戳的合唱词');
    assert.equal(messages.length, 4);
    assert.doesNotMatch(messages.join('\n'), unrelated);
    for (const prompt of [messages[1], messages[3]]) assert.match(prompt, /正午的白色海岸/);
    assert.match(messages[1], /MV-001 \| 00:00 - 00:05/);
    assert.match(messages[3], /MV-021 \| 01:40 - 01:45/);
    assert.match(messages[1], /全曲歌词与标注.*结尾同唱/);
    assert.match(messages[1], /index=0 .*"text":"男声第一句","singer":"男声".*"text":"女声回应","singer":"女声"/);
    assert.match(messages[3], /index=20 .*"text":"结尾同唱","singer":"合唱"/);
    assert.match(messages[3], /无时间戳的歌词与标注.*无时间戳的合唱词/);
    const shots = [...sunny.matchAll(/event: shot\ndata: (.+)/g)].map(([, data]) => JSON.parse(data));
    assert.equal(shots.length, 21);
    for (const shot of shots) {
      assert.deepEqual(shot.character_refs, ['CHAR-NOVA']);
      assert.match(shot.video_prompt, /^出镜参考人物：夜行艺人/);
      assert.match(shot.video_prompt, /正午的白色海岸/);
      assert.doesNotMatch(shot.video_prompt.split('\n')[1], unrelated);
    }
    assert.match(shots[0].video_prompt, /0\.00–2\.50 秒 男声，2\.50–5\.00 秒 女声/);
    assert.match(shots[20].video_prompt, /1\.00–5\.00 秒 合唱/);

    const neutral = await generate('   ', [{ index: 0 }]);
    assert.match(messages[1], /留空，按中性构图与运镜规则生成/);
    assert.doesNotMatch(messages[1], unrelated);
    assert.match(neutral, /保持中性背景/);

    await generate('夜行艺人在雨夜登台', [{ index: 0 }]);
    assert.match(messages[1], /夜行艺人在雨夜登台/);
    assert.match(messages[1], /"subject":"<Subject 1>","name":"夜行艺人"/);
  } finally {
    if (prevKey === undefined) delete process.env.AIAND_API_KEY;
    else process.env.AIAND_API_KEY = prevKey;
    await new Promise((resolve) => server.close(resolve));
  }
});

test('MV router slices MP3, streams storyboard script via SSE, and merges final MV with master audio', async (t) => {
  try { await mediaTool('ffmpeg', ['-version']); } catch { t.skip('FFmpeg not installed'); return; }
  const folder = await mkdtemp(path.join(tmpdir(), 'mv-test-'));
  const videoFolder = path.join(folder, 'videos');
  const prevKey = process.env.AIAND_API_KEY;
  process.env.AIAND_API_KEY = 'test-key';

  const mockStreamRequest = async () => {
    const ndjsonLines = [
      JSON.stringify({ type: 'story', title: '霓虹归途', storyline: '主角穿越雨夜都市寻找微光。', visual_theme: '雨夜霓虹', color_palette: '青蓝与洋红' }),
      JSON.stringify({ type: 'shot', index: 0, shot_id: 'MV-001', section: 'Intro', mood: '静谧', camera: '远景推进', scene_transition: '开场淡入', image_prompt: '雨夜霓虹天台远景，青蓝反光。', video_prompt: '远景缓慢推进，雨丝滑落天台栏杆，<Subject 1>背对镜头望向都市。', use_previous_frame: false }),
      JSON.stringify({ type: 'shot', index: 1, shot_id: 'MV-002', section: 'Chorus', mood: '爆发', camera: '低角度环绕', scene_transition: '硬切新场景', image_prompt: '街道仰拍特写，霓虹招牌折射水洼。', video_prompt: '【硬切新场景】低角度环绕镜头跟随<Subject 1>大步奔跑穿过水洼，光影飞速掠过。', use_previous_frame: false }),
    ].join('\n');

    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        for (let i = 0; i < ndjsonLines.length; i += 25) {
          const piece = ndjsonLines.slice(i, i + 25);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`));
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const app = express();
  app.use('/api/mv', mvRouter({ folder: path.join(folder, 'mv'), videoFolder, request: mockStreamRequest }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Generate a 9-second sine-wave MP3 and slice at 5s pace (should produce 2 slices)
    const sampleMp3 = path.join(folder, 'sample.mp3');
    await mediaTool('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=9', '-c:a', 'libmp3lame', '-b:a', '128k', sampleMp3]);
    const mp3Base64 = (await readFile(sampleMp3)).toString('base64');

    const sliceRes = await fetch(base + '/api/mv/slice', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioDataUrl: `data:audio/mpeg;base64,${mp3Base64}`,
        filename: 'neon-song.mp3',
        pace: 5,
        lrcText: '[ti:霓虹归途]\n[00:00.00][Intro]雨声落下\n[00:05.50][Chorus]奔向霓虹',
      }),
    });
    assert.equal(sliceRes.status, 200);
    const sliced = await sliceRes.json();
    assert.equal(sliced.slices.length, 2);
    assert.equal(sliced.meta.title, '霓虹归途');

    // Verify each sliced MP3 is accessible and strictly within <= 5.02s for MiniMax H3
    for (const s of sliced.slices) {
      const audioRes = await fetch(base + s.audioUrl);
      assert.equal(audioRes.status, 200);
      const localSlice = path.join(folder, 'mv', sliced.sessionId, `slice-${String(s.index).padStart(3, '0')}.mp3`);
      const dur = await decodedAudioDuration(localSlice);
      assert.ok(dur > 0 && dur <= 5.02, `slice ${s.index} duration ${dur} exceeds 5.02s`);
    }

    // 2. Stream script generation via SSE
    const streamRes = await fetch(base + '/api/mv/script-stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: sliced.meta.title,
        genre: 'electronic',
        visualStyle: 'cyberpunk',
        pace: 5,
        inspiration: '雨夜寻光',
        characters: [{ name: 'Nova', role: 'MV 主角' }],
        slices: sliced.slices,
      }),
    });
    assert.equal(streamRes.status, 200);
    const sseText = await streamRes.text();
    assert.match(sseText, /event: story/);
    assert.match(sseText, /霓虹归途/);
    assert.match(sseText, /MV-001/);
    assert.match(sseText, /MV-002/);
    assert.match(sseText, /event: done/);

    // 3. Merge two dummy MP4 clips + master MP3 into final MV MP4
    const clipA = 'mvclip_aaaaaaaaaaaaaaaa';
    const clipB = 'mvclip_bbbbbbbbbbbbbbbb';
    await mediaTool('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=64x64:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(folder, 'a.mp4')]);
    await mediaTool('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=64x64:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(folder, 'b.mp4')]);
    const { mkdir, copyFile } = await import('node:fs/promises');
    await mkdir(videoFolder, { recursive: true });
    await copyFile(path.join(folder, 'a.mp4'), path.join(videoFolder, clipA + '.mp4'));
    await copyFile(path.join(folder, 'b.mp4'), path.join(videoFolder, clipB + '.mp4'));

    const mergeRes = await fetch(base + '/api/mv/merge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: sliced.sessionId, videoIds: [clipA, clipB] }),
    });
    assert.equal(mergeRes.status, 200);
    const merged = await mergeRes.json();
    assert.match(merged.url, /^\/api\/mv\/merged\//);
    const mergedFileRes = await fetch(base + merged.url);
    assert.equal(mergedFileRes.status, 200);
    const mergedBytes = await mergedFileRes.arrayBuffer();
    assert.ok(mergedBytes.byteLength > 1000);
  } finally {
    if (prevKey === undefined) delete process.env.AIAND_API_KEY;
    else process.env.AIAND_API_KEY = prevKey;
    await new Promise((r) => server.close(r));
    await rm(folder, { recursive: true, force: true });
  }
});

test('MV projects and cloud character library persist, edit, list, and delete cleanly', async () => {
  const { fakeBucket } = await import('./test-support/fake-bucket.js');
  const { createCloudStore } = await import('./cloud-store.js');
  const folder = await mkdtemp(path.join(tmpdir(), 'mv-cloud-test-'));
  const bucket = fakeBucket();
  const app = express();
  app.use('/api/mv', mvRouter({ folder, getStore: () => createCloudStore(bucket, 'user-mv-1') }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Add a character with image + prompt
    const pngDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';
    const createRes = await fetch(base + '/api/mv/characters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '赛博歌姬 Nova', prompt: '银蓝短发，机能风外套', image: pngDataUrl }),
    });
    assert.equal(createRes.status, 200);
    const { character } = await createRes.json();
    assert.equal(character.name, '赛博歌姬 Nova');
    assert.equal(character.prompt, '银蓝短发，机能风外套');
    assert.equal(character.image, pngDataUrl);

    // 2. List characters and edit existing character's prompt without re-uploading image
    const listChars1 = await (await fetch(base + '/api/mv/characters')).json();
    assert.equal(listChars1.characters.length, 1);
    const editRes = await fetch(base + '/api/mv/characters', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: character.id, name: 'Nova 2.0', prompt: '升级版霓虹外套与光环' }),
    });
    assert.equal(editRes.status, 200);
    const edited = (await editRes.json()).character;
    assert.equal(edited.id, character.id);
    assert.equal(edited.name, 'Nova 2.0');
    assert.equal(edited.prompt, '升级版霓虹外套与光环');
    assert.equal(edited.image, pngDataUrl);

    // 3. Save an MV project, list it, reload it, then delete it
    const pid = 'mvproj_1234567890abcdef';
    const assetRes = await fetch(`${base}/api/mv/projects/${pid}/scenes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: pngDataUrl }),
    });
    assert.equal(assetRes.status, 200);
    const { url: sceneImageUrl } = await assetRes.json();
    const saveRes = await fetch(base + '/api/mv/projects/' + pid, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audioName: 'night-drive.mp3',
        visualStyle: 'cyberpunk',
        genre: 'electronic',
        pace: 5,
        videoConcurrency: 3,
        lrcText: '[00:00.00]Hello neon',
        selectedCharacterIds: [character.id],
        optionalCharacterIds: [character.id],
        story: { title: '霓虹夜航', storyline: '穿梭未来城市' },
        session: { sessionId: '11111111-1111-1111-1111-111111111111', slices: [{ index: 0, shotId: 'MV-001' }] },
        shots: { 0: { index: 0, shot_id: 'MV-001', video_prompt: '推进雨夜街道', character_refs: [], cast_edited: true, scene_image_url: sceneImageUrl } },
      }),
    });
    assert.equal(saveRes.status, 200);

    const projectsList = await (await fetch(base + '/api/mv/projects')).json();
    assert.equal(projectsList.projects.length, 1);
    assert.equal(projectsList.projects[0].title, '霓虹夜航');
    assert.equal(projectsList.projects[0].sliceCount, 1);
    assert.equal(projectsList.projects[0].scriptedCount, 1);

    const loaded = await (await fetch(base + '/api/mv/projects/' + pid)).json();
    assert.equal(loaded.story.title, '霓虹夜航');
    assert.equal(loaded.videoConcurrency, 3);
    assert.deepEqual(loaded.selectedCharacterIds, [character.id]);
    assert.deepEqual(loaded.optionalCharacterIds, [character.id]);
    assert.deepEqual(loaded.shots[0].character_refs, []);
    assert.equal(loaded.shots[0].cast_edited, true);
    const sceneImage = await fetch(base + loaded.shots[0].scene_image_url);
    assert.equal(sceneImage.headers.get('content-type'), 'image/png');
    assert.equal(Buffer.from(await sceneImage.arrayBuffer()).toString('base64'), pngDataUrl.split(',')[1]);

    // 4. Delete both project and character
    assert.equal((await fetch(base + '/api/mv/projects/' + pid, { method: 'DELETE' })).status, 200);
    assert.equal((await fetch(base + sceneImageUrl)).status, 404);
    assert.equal((await fetch(base + '/api/mv/characters/' + character.id, { method: 'DELETE' })).status, 200);
    assert.equal((await (await fetch(base + '/api/mv/projects')).json()).projects.length, 0);
    assert.equal((await (await fetch(base + '/api/mv/characters')).json()).characters.length, 0);
  } finally {
    await new Promise((r) => server.close(r));
    await rm(folder, { recursive: true, force: true });
  }
});
