import test, {after, before} from 'node:test';
import assert from 'node:assert/strict';
import {MODEL, parseOutput, requestDirector} from './director.js';

const previousKey = process.env.AIAND_API_KEY;
before(() => { process.env.AIAND_API_KEY = 'director-test-key'; });
after(() => {
 if (previousKey === undefined) delete process.env.AIAND_API_KEY;
 else process.env.AIAND_API_KEY = previousKey;
});

function completionStream(events) {
 const bytes = Buffer.from(events.join('\r\n\r\n') + '\r\n\r\n');
 return new Response(new ReadableStream({
  start(controller) {
   for (let i = 0; i < bytes.length; i += 2) controller.enqueue(bytes.subarray(i, i + 2));
   controller.close();
  },
 }), {headers:{'Content-Type':'text/event-stream; charset=utf-8'}});
}

function choiceEvent(choice) {
 return `data: ${JSON.stringify({choices:[choice]})}`;
}

test('director requests SSE and assembles project content across transport chunks', async () => {
 const project = {schema:'mv-maker-project', schema_version:4, project:{direction_name:'水彩雨夜'}};
 const json = JSON.stringify(project);
 const raw = await requestDirector('system', 'brief', {request: async (_url, options) => {
  const body = JSON.parse(options.body);
  assert.equal(body.model, MODEL);
  assert.equal(body.stream, true);
  assert.equal(body.reasoning_effort, 'low');
  assert.equal(options.headers.Accept, 'text/event-stream');
  return completionStream([
   ': keep-alive',
   choiceEvent({delta:{reasoning_content:'ignored'}}),
   choiceEvent({delta:{content:json.slice(0,-4)}}),
   choiceEvent({delta:{content:json.slice(-4)}}),
   choiceEvent({delta:{},finish_reason:'stop'}),
   'data: {"choices":[],"usage":{}}',
   'data: [DONE]',
  ]);
 }});
 assert.deepEqual(parseOutput(raw), project);
});

test('director preserves the token limit and rejects a stream closed before its end marker', async () => {
 const lastChunk = choiceEvent({delta:{content:'{}'}, finish_reason:'length'});
 const raw = await requestDirector('system', 'brief', {request: async () => completionStream([lastChunk,'data: [DONE]'])});
 assert.throws(() => parseOutput(raw), /模型输出被截断/);
 await assert.rejects(
  requestDirector('system', 'brief', {request: async () => completionStream([lastChunk])}),
  /生成完成前中断/,
 );
});

test('director distinguishes response timeouts from network and provider errors', async () => {
 const failedFetch = code => async () => {
  throw new TypeError('fetch failed', {cause:Object.assign(new Error('transport error'), {code})});
 };
 await assert.rejects(requestDirector('s', 'p', {request:failedFetch('UND_ERR_HEADERS_TIMEOUT')}), /模型响应超时/);
 await assert.rejects(requestDirector('s', 'p', {request:failedFetch('ECONNRESET')}), /连接导演模型失败/);
 await assert.rejects(requestDirector('s', 'p', {request:async () => new Response(null,{status:401})}), /401/);
 await assert.rejects(
  requestDirector('s', 'p', {request:async () => completionStream(['data: {"error":{"message":"provider error"}}','data: [DONE]'])}),
  /生成途中返回错误/,
 );
});
