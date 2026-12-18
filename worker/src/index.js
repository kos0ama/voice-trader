// VoiceTrader のプロジェクト保存用 Worker。
// R2 バケットに .vtvoice ファイルを保存し、一覧・取得・削除の API を提供する。
//
//   GET    /api/projects          : 保存済みプロジェクトの一覧
//   GET    /api/projects/<name>   : プロジェクトを取得
//   PUT    /api/projects/<name>   : プロジェクトを保存（上書き）
//   DELETE /api/projects/<name>   : プロジェクトを削除
//
// 認証は x-auth-token ヘッダーと AUTH_TOKEN（wrangler secret）の照合。
// AUTH_TOKEN が設定されていない場合は起動しない（誤って公開しないため）。

const PREFIX = 'projects/';

function corsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'content-type, x-auth-token',
    'access-control-max-age': '86400',
  };
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...corsHeaders() },
  });
}

// R2 のマルチパートアップロード。
//   POST   /api/projects/<name>/multipart            : 開始 → { uploadId }
//   PUT    /api/projects/<name>/multipart/<part>     : パート送信 → { partNumber, etag }
//   POST   /api/projects/<name>/multipart/complete   : 完了（body: { parts })
//   DELETE /api/projects/<name>/multipart/abort      : 中断
async function handleMultipart(request, url, path, env) {
  const uploadId = url.searchParams.get('uploadId');

  const create = path.match(/^\/api\/projects\/(.+)\/multipart$/);
  if (create && request.method === 'POST') {
    const key = PREFIX + create[1].replace(/[\\/:*?"<>|]/g, '_');
    const upload = await env.PROJECTS.createMultipartUpload(key);
    return json({ uploadId: upload.uploadId, key: upload.key });
  }

  const part = path.match(/^\/api\/projects\/(.+)\/multipart\/(\d+)$/);
  if (part && request.method === 'PUT') {
    if (!uploadId) return json({ error: 'uploadId が必要です' }, 400);
    const key = PREFIX + part[1].replace(/[\\/:*?"<>|]/g, '_');
    const upload = env.PROJECTS.resumeMultipartUpload(key, uploadId);
    const uploaded = await upload.uploadPart(Number(part[2]), request.body);
    return json(uploaded);
  }

  const complete = path.match(/^\/api\/projects\/(.+)\/multipart\/complete$/);
  if (complete && request.method === 'POST') {
    if (!uploadId) return json({ error: 'uploadId が必要です' }, 400);
    const key = PREFIX + complete[1].replace(/[\\/:*?"<>|]/g, '_');
    const upload = env.PROJECTS.resumeMultipartUpload(key, uploadId);
    const { parts } = await request.json();
    const object = await upload.complete(parts ?? []);
    return json({ key: object.key, saved: true });
  }

  const abort = path.match(/^\/api\/projects\/(.+)\/multipart\/abort$/);
  if (abort && request.method === 'DELETE') {
    if (!uploadId) return json({ error: 'uploadId が必要です' }, 400);
    const key = PREFIX + abort[1].replace(/[\\/:*?"<>|]/g, '_');
    const upload = env.PROJECTS.resumeMultipartUpload(key, uploadId);
    await upload.abort();
    return json({ aborted: true });
  }

  return null;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders() });
    }

    if (!env.AUTH_TOKEN) {
      return json({ error: 'AUTH_TOKEN が設定されていません' }, 500);
    }
    if (request.headers.get('x-auth-token') !== env.AUTH_TOKEN) {
      return json({ error: '合言葉が違います' }, 401);
    }

    const path = decodeURIComponent(url.pathname);
    try {
      if (path === '/api/projects' && request.method === 'GET') {
        const listed = await env.PROJECTS.list({ prefix: PREFIX });
        const projects = listed.objects
          .map((object) => ({
            key: object.key,
            name: object.key.slice(PREFIX.length).replace(/\.vtvoice$/, ''),
            size: object.size,
            uploaded: object.uploaded ? object.uploaded.toISOString() : null,
          }))
          .sort((a, b) => (b.uploaded ?? '').localeCompare(a.uploaded ?? ''));
        return json({ projects });
      }

      // 分割アップロード（1 リクエストの上限を超えるファイル用）
      const multipart = await handleMultipart(request, url, path, env);
      if (multipart) return multipart;

      const match = path.match(/^\/api\/projects\/(.+)$/);
      if (match) {
        const name = match[1].replace(/[\\/:*?"<>|]/g, '_');
        const key = PREFIX + name;

        if (request.method === 'GET') {
          const object = await env.PROJECTS.get(key);
          if (!object) return json({ error: '見つかりません' }, 404);
          return new Response(object.body, {
            headers: {
              'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
              ...corsHeaders(),
            },
          });
        }

        if (request.method === 'PUT') {
          await env.PROJECTS.put(key, request.body, {
            httpMetadata: { contentType: request.headers.get('content-type') ?? 'application/octet-stream' },
          });
          return json({ key, saved: true });
        }

        if (request.method === 'DELETE') {
          await env.PROJECTS.delete(key);
          return json({ deleted: key });
        }
      }

      return json({ error: 'not found' }, 404);
    } catch (error) {
      return json({ error: error.message }, 500);
    }
  },
};
