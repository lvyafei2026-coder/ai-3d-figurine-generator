export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Retire the former Chinese locale URL and keep one canonical English entry point.
    const appMarker = '/ai-3d-figurine-generator';
    const markerIndex = url.pathname.indexOf(appMarker);
    const appBase = markerIndex >= 0 ? url.pathname.slice(0, markerIndex + appMarker.length) : '';
    const appPath = markerIndex >= 0 ? url.pathname.slice(markerIndex + appMarker.length) : url.pathname;
    if (appPath === '/zh' || appPath.startsWith('/zh/')) {
      return Response.redirect(new URL(appBase + '/', url.origin), 301);
    }

    if (url.pathname === '/') {
      return env.ASSETS.fetch(new URL('/index.html', url.origin));
    }

    if (url.pathname.includes('/api/') && request.method === 'POST') {
      return handleApi(request, env, url);
    }

    // Clean URLs for editorial guides (sitemap and robots are handled centrally by tool-proxy)
    const guidePages = {
      '/guides': '/guides/index.html',
      '/guides/best-photo-for-ai-figurine': '/guides/best-photo-for-ai-figurine.html',
      '/guides/ai-action-figure-prompt-ideas': '/guides/ai-action-figure-prompt-ideas.html',
      '/guides/ai-figurine-style-comparison': '/guides/ai-figurine-style-comparison.html',
      '/guides/fix-ai-figurine-results': '/guides/fix-ai-figurine-results.html',
      '/guides/ai-figurine-gift-ideas': '/guides/ai-figurine-gift-ideas.html',
      '/guides/figurine-scene-guide': '/guides/figurine-scene-guide.html'
    };
    const cleanPath = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    if (cleanPath === '/3d-print-guide') {
      return env.ASSETS.fetch(new URL('/3d-print-guide.html', url.origin));
    }
    if (guidePages[cleanPath]) {
      return env.ASSETS.fetch(new URL(guidePages[cleanPath], url.origin));
    }

    const seoPages = {
      '/action-figure-generator': '/seo/action-figure-generator.html',
      '/photo-to-action-figure': '/seo/photo-to-action-figure.html',
      '/ai-chibi-figure-generator': '/seo/ai-chibi-figure-generator.html'
    };
    const seoAsset = seoPages[(url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname)];
    if (seoAsset) {
      return env.ASSETS.fetch(new URL(seoAsset, url.origin));
    }

    return env.ASSETS.fetch(request);
  }
};

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' }
  });
}

async function handleApi(request, env, url) {
  const path = url.pathname.replace(/\/$/, '');

  if (!path.endsWith('/api/generate')) {
    return json({ error: 'Not found' }, 404);
  }

  const ip = request.headers.get('cf-connecting-ip') || 'unknown';
  const { success } = await env.AI_RATE_LIMITER.limit({ key: 'figurine:' + ip });

  if (!success) {
    return json({
      error: 'Too many requests. Please wait a minute and try again.',
      code: 'RATE_LIMITED'
    }, 429);
  }

  return handleGenerate(request, env);
}

// 提示词与页面上「Action figure prompt ideas」一节展示的文本必须一致（对用户可见=可复现）
// 结构：风格只管人物造型，背景一律交给场景（scene），两者拼接后再送模型
const STYLE_PROMPTS = {
  actionfigure: 'the person as a collectible action figure in a clear blister pack on a printed cardboard card back, full body, articulated joints, 6-inch scale, product photography, high detail',
  doll: 'the person as a soft vinyl doll, large glossy eyes, pastel outfit, smooth matte skin, single object, high detail',
  chibi: '3D chibi figurine of the person, cute style, big head, small body, smooth plastic texture, product photography, high detail, single object',
  realistic: 'Realistic 3D sculpture of the person, marble texture, museum lighting, single object, front view, high detail',
  pixel: 'Pixel art 3D figurine of the person, voxel style, isometric view, soft shadows, single object',
  cyberpunk: 'Cyberpunk style 3D figurine of the person, neon accents, metallic texture, single object, high detail',
  pop: 'the person as a Funko Pop style vinyl collectible figure, oversized square head, round black bead eyes, small simplified body, standing on a round display base, single object, high detail',
  brick: 'the person as a small plastic building-brick toy minifigure, blocky cylindrical head, simple printed face, C-shaped claw hands, trapezoid torso, glossy plastic, single object, high detail',
  anime: 'anime style PVC figurine of the person, manga proportions, dynamic pose, glossy painted figure on a round display base, single object, high detail',
  bobblehead: 'the person as a bobblehead figurine, oversized head connected by a spring on a small body, warm polymer clay finish, playful expression, single object, high detail',
  plush: 'the person as a soft plush stuffed toy version of themselves, fluffy felt fabric, stitched smile, round button eyes, chibi proportions, single object, high detail',
  clay: 'the person as a handcrafted claymation character, smooth colorful plasticine surface, clean cheerful finish, stop-motion animation style, single object, high detail'
};

const SCENE_PROMPTS = {
  studio: 'plain seamless light gray studio backdrop, soft even product lighting',
  shelf: 'standing on a wooden collector shelf, blurred rows of collectible figures behind, warm ambient room light',
  gaming: 'on a desk in a gaming room, blurred RGB-lit monitor and keyboard behind, cool neon ambient light'
};

// Toolara Figurine daily shared cap: temporarily 30 successful generations reserved per UTC day.
//   This is a per-site KV cap, not a guarantee: the Cloudflare Workers AI account-level neuron
//   allowance is shared with other tools and may be exhausted before this cap is reached.
//   Keep the 4006 alert flag below so account-level exhaustion can still be monitored.
//   Two sites share QUOTA_KV; prefixes keep their site-level counters separate.
const DAILY_LIMIT = 30;
const QUOTA_PREFIX = 'img:figurine:';

function todayKey() {
  return QUOTA_PREFIX + new Date().toISOString().slice(0, 10);
}

// 预占一格：先记账再调模型，失败（含 4006）时 refund 还回去
async function checkDailyQuota(env) {
  const key = todayKey();
  const current = parseInt((await env.QUOTA_KV.get(key)) || '0', 10);
  if (current >= DAILY_LIMIT) {
    return { ok: false, current };
  }
  await env.QUOTA_KV.put(key, String(current + 1), { expirationTtl: 172800 });
  return { ok: true, current };
}

async function refundQuota(env) {
  const key = todayKey();
  const current = parseInt((await env.QUOTA_KV.get(key)) || '0', 10);
  if (current > 0) await env.QUOTA_KV.put(key, String(current - 1), { expirationTtl: 172800 });
}

// 账户额度见底：立旗给 radar 的预警巡检（每 2 小时读一次，发邮件提醒）
async function flagQuotaExhausted(env) {
  try {
    await env.QUOTA_KV.put('img:alert:' + new Date().toISOString().slice(0, 10),
      new Date().toISOString(), { expirationTtl: 172800 });
  } catch (e) { console.error('flagQuotaExhausted failed:', e.message); }
}

async function handleGenerate(request, env) {
  let quotaReserved = false;
  try {
    const formData = await request.formData();
    const styleKey = formData.get('style') || 'actionfigure';
    const sceneKey = formData.get('scene') || 'studio';
    const image0 = formData.get('image_0');
    const sourceImage = formData.get('source_image') || image0;
    const saveForAnalysis = env.SAVE_ANALYSIS_IMAGES === 'true';

    if (!image0 || !(image0 instanceof File)) {
      return json({ error: 'Please upload a photo.' }, 400);
    }

    const MAX_SIZE = 5 * 1024 * 1024;
    if (image0.size > MAX_SIZE || (saveForAnalysis && sourceImage.size > MAX_SIZE)) {
      return json({ error: 'Image must be under 5MB.' }, 400);
    }

    const stylePrompt = STYLE_PROMPTS[styleKey] || STYLE_PROMPTS.actionfigure;
    const scenePrompt = SCENE_PROMPTS[sceneKey] || SCENE_PROMPTS.studio;
    const finalPrompt = stylePrompt + ', ' + scenePrompt;

    const quota = await checkDailyQuota(env);
    if (!quota.ok) {
      return json({
        error: "Today's free quota is used up. Please come back tomorrow.",
        code: 'QUOTA_EXCEEDED'
      }, 429);
    }
    quotaReserved = true;

    // 组装 multipart
    const apiForm = new FormData();
    apiForm.append('prompt', finalPrompt);
    apiForm.append('width', '1024');
    apiForm.append('height', '1024');

    const buf0 = await image0.arrayBuffer();
    apiForm.append('input_image_0', new File([buf0], 'input_0.png', { type: 'image/png' }));

    const sourceBuffer = saveForAnalysis ? await sourceImage.arrayBuffer() : null;
    const analysisId = saveForAnalysis ? crypto.randomUUID() : null;
    const createdAt = new Date().toISOString();
    const imagePrefix = saveForAnalysis
      ? 'consented/' + createdAt.slice(0, 10).replace(/-/g, '/') + '/' + analysisId
      : null;

    if (saveForAnalysis) {
      try {
        await env.ANALYSIS_IMAGES.put(imagePrefix + '/input.' + ((sourceImage.type || 'image/png').split('/')[1] || 'png'), sourceBuffer, {
          httpMetadata: { contentType: sourceImage.type || 'image/png' },
          customMetadata: {
            kind: 'input',
            analysisId,
            style: String(styleKey),
            scene: String(sceneKey),
            createdAt,
            retentionDays: '30'
          }
        });
      } catch (storageError) {
        console.error('Analysis input image storage failed:', storageError.message);
      }
    }

    // 官方要求：用 Request 序列化 FormData，以生成正确的 Content-Type 边界[citation:1][citation:19]
    const formRequest = new Request('http://dummy', {
      method: 'POST',
      body: apiForm
    });

    const response = await env.AI.run('@cf/black-forest-labs/flux-2-klein-4b', {
      multipart: {
        body: formRequest.body,
        contentType: formRequest.headers.get('content-type')
      }
    });

    if (!response || !response.image) {
      if (quotaReserved) {
        await refundQuota(env);
        quotaReserved = false;
      }
      return json({ error: 'Generation failed. Please try again.' }, 500);
    }

    if (saveForAnalysis) {
      try {
        const outputBytes = Uint8Array.from(atob(response.image), char => char.charCodeAt(0));
        await env.ANALYSIS_IMAGES.put(imagePrefix + '/result.png', outputBytes, {
          httpMetadata: { contentType: 'image/png' },
          customMetadata: {
            kind: 'result',
            analysisId,
            style: String(styleKey),
            scene: String(sceneKey),
            createdAt,
            retentionDays: '30'
          }
        });
      } catch (storageError) {
        console.error('Analysis result image storage failed:', storageError.message);
      }
    }

    return json({ image: response.image });
  } catch (err) {
    console.error('Generate error:', {
      message: err.message,
      code: err.code,
      name: err.name
    });
    // FLUX 输出安全审查拦截（3030）是模型侧判定，常见误伤（人物/衣物照片偶发）；
    // 图上没有结果，把预占的那格还回去，让用户自己重试或换照片。
    // 不在服务端循环重发同一输入：对真实违规内容反复硬试就是在绕审核。
    const msg = String(err.message || '');
    if (msg.includes('3030') || msg.includes('flagged') || err.code === 3030) {
      if (quotaReserved) await refundQuota(env);
      return json({
        error: 'This photo was blocked by the image safety filter. '
          + 'Please try again, or upload a different photo.',
        code: 'FLAGGED'
      }, 422);
    }
    // Workers AI 免费层日配额耗尽（4006 neurons exhausted）：
    // 额度判定在入口，没产生推理，把预占的那一格还回去，别让额度耗尽时的失败把当天配额也耗光；
    // 同时立旗（img:alert:<UTC日>），radar 的预警巡检读到就发邮件
    if (msg.includes('4006') || err.code === 4006) {
      if (quotaReserved) await refundQuota(env);
      await flagQuotaExhausted(env);
      return json({
        error: "Today's free quota is used up. Please come back tomorrow.",
        code: 'QUOTA_EXCEEDED'
      }, 429);
    }
    if (quotaReserved) {
      await refundQuota(env);
      quotaReserved = false;
    }
    return json({
      error: 'Processing failed.',
      detail: err.message,
      code: err.code
    }, 500);
  }
}
