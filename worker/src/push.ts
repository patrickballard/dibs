// Push notifications through Firebase Cloud Messaging (HTTP v1).
// Configured by FCM_SERVICE_ACCOUNT (the service account JSON from the Firebase console).
// Without it, sendPush does nothing and the app falls back to polling.

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
}

let cached: { token: string; exp: number; email: string } | null = null;

const b64url = (bytes: Uint8Array | string) => {
  const raw = typeof bytes === 'string' ? bytes : String.fromCharCode(...bytes);
  return btoa(raw).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

async function accessToken(sa: ServiceAccount, fetcher: typeof fetch): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.email === sa.client_email && cached.exp - 60 > now) return cached.token;
  const header = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    }),
  );
  const pem = sa.private_key.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${header}.${claims}`)));
  const res = await fetcher('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${header}.${claims}.${b64url(sig)}`,
  });
  if (!res.ok) throw new Error(`FCM auth failed (${res.status})`);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  cached = { token: data.access_token, exp: now + data.expires_in, email: sa.client_email };
  return data.access_token;
}

export type PushResult = 'sent' | 'not-configured' | 'no-token' | 'unregistered';

/** Sends one notification. 'unregistered' means the device token is dead and should be forgotten. */
export async function sendPush(
  serviceAccountJson: string | undefined,
  deviceToken: string | null | undefined,
  msg: { title: string; body: string; data?: Record<string, string> },
  fetcher: typeof fetch = (input, init) => fetch(input, init),
): Promise<PushResult> {
  if (!serviceAccountJson) return 'not-configured';
  if (!deviceToken) return 'no-token';
  const sa: ServiceAccount = JSON.parse(serviceAccountJson);
  const token = await accessToken(sa, fetcher);
  const res = await fetcher(`https://fcm.googleapis.com/v1/projects/${sa.project_id}/messages:send`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({
      message: {
        token: deviceToken,
        notification: { title: msg.title, body: msg.body },
        data: msg.data ?? {},
        android: { priority: 'high', notification: { channel_id: 'matches' } },
      },
    }),
  });
  if (res.status === 404 || res.status === 400) {
    const text = await res.text();
    // Only a bad device token makes us forget it; any other 400 is our bug and should surface.
    if (/UNREGISTERED|registration token|registration-token/i.test(text)) return 'unregistered';
    throw new Error(`FCM send failed (${res.status})`);
  }
  if (!res.ok) throw new Error(`FCM send failed (${res.status})`);
  return 'sent';
}
