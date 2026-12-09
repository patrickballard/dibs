import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto';
import { sendPush } from './push.ts';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const sa = JSON.stringify({
  project_id: 'demo-project',
  client_email: 'push@demo-project.iam.gserviceaccount.com',
  private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
});

function fakeGoogle(sendStatus: number, sendBody = '{}') {
  const calls: { url: string; body: string; auth?: string }[] = [];
  const fetcher = (async (url: string, init: any) => {
    calls.push({ url, body: String(init.body), auth: init.headers?.authorization });
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'tok', expires_in: 3600 }));
    return new Response(sendBody, { status: sendStatus });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

test('push is skipped when Firebase is not set up or the player has no device', async () => {
  assert.equal(await sendPush(undefined, 'device', { title: 't', body: 'b' }), 'not-configured');
  assert.equal(await sendPush(sa, null, { title: 't', body: 'b' }), 'no-token');
});

test('push signs a valid RS256 token and sends to the right project', async () => {
  const g = fakeGoogle(200);
  assert.equal(await sendPush(sa, 'device-1', { title: 'You’re on the clock', body: 'Your pick.', data: { matchId: 'abc' } }, g.fetcher), 'sent');
  const assertion = new URLSearchParams(g.calls[0].body).get('assertion')!;
  const [h, c, s] = assertion.split('.');
  const ok = verify('sha256', Buffer.from(`${h}.${c}`), createPublicKey(privateKey), Buffer.from(s, 'base64url'));
  assert.ok(ok, 'JWT signature verifies with the service account key');
  assert.equal(JSON.parse(Buffer.from(c, 'base64url').toString()).iss, 'push@demo-project.iam.gserviceaccount.com');
  const send = g.calls.find((x) => x.url.includes('fcm.googleapis.com'))!;
  assert.match(send.url, /projects\/demo-project\/messages:send$/);
  assert.equal(send.auth, 'Bearer tok');
  assert.equal(JSON.parse(send.body).message.data.matchId, 'abc');
});

test('a dead device token is reported, other errors are not swallowed', async () => {
  const dead = fakeGoogle(404, '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}');
  assert.equal(await sendPush(sa, 'old-device', { title: 't', body: 'b' }, dead.fetcher), 'unregistered');
  const broken = fakeGoogle(400, '{"error":{"message":"Invalid JSON payload"}}');
  await assert.rejects(sendPush(sa, 'device', { title: 't', body: 'b' }, broken.fetcher), /FCM send failed \(400\)/);
});
