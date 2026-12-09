let selectedFile = null;
let selectedOriginalFile = null;
let currentPreset = 'actionfigure';
let currentScene = 'studio';

const uploadZone = document.getElementById('uploadZone');
const fileInput = document.getElementById('fileInput');
const preview = document.getElementById('preview');
const previewThumb = document.getElementById('previewThumb');
const sampleImg = document.getElementById('sampleImg');
const sampleTag = document.getElementById('sampleTag');
const resultImg = document.getElementById('resultImg');
const generateBtn = document.getElementById('generateBtn');
const errorEl = document.getElementById('error');
const stage = document.getElementById('stage');
const previewHint = document.getElementById('previewHint');
const loadingHint = document.getElementById('loadingHint');
const resultBar = document.getElementById('resultBar');
const resultDisclaimer = document.getElementById('resultDisclaimer');
 
const DAILY_CLIENT_LIMIT = 3;
const DAILY_USAGE_KEY_PREFIX = 'toolara-figurine-daily-';

function getDailyUsage() {
  const day = new Date().toISOString().slice(0, 10);
  try {
    const count = Number.parseInt(localStorage.getItem(DAILY_USAGE_KEY_PREFIX + day) || '0', 10);
    return { day, count: Number.isFinite(count) ? Math.max(0, count) : 0 };
  } catch (e) {
    return { day, count: 0 };
  }
}

function recordDailyUsage() {
  const usage = getDailyUsage();
  const nextCount = usage.count + 1;
  try {
    localStorage.setItem(DAILY_USAGE_KEY_PREFIX + usage.day, String(nextCount));
  } catch (e) {
    // Client-side limits are best-effort when browser storage is unavailable.
  }
  updateDailyLimitNotice();
  return nextCount;
}

function updateDailyLimitNotice() {
  const notice = document.getElementById('dailyLimitNotice');
  if (!notice) return;
  const usage = getDailyUsage();
  const remaining = Math.max(0, DAILY_CLIENT_LIMIT - usage.count);
  const tr = t();
  notice.textContent = remaining > 0
    ? (tr.dailyLimitRemaining || '{remaining} of 3 generations remaining today.').replace('{remaining}', String(remaining))
    : (tr.dailyLimitReached || "You've used all 3 generations available on this browser today. Come back after 00:00 UTC.");
}


uploadZone.addEventListener('click', () => fileInput.click());
uploadZone.addEventListener('dragover', (e) => { e.preventDefault(); uploadZone.classList.add('dragover'); });
uploadZone.addEventListener('dragleave', () => uploadZone.classList.remove('dragover'));
uploadZone.addEventListener('drop', (e) => {
  e.preventDefault();
  uploadZone.classList.remove('dragover');
  const f = e.dataTransfer.files[0];
  if (f) handleFile(f);
});
fileInput.addEventListener('change', () => {
  const f = fileInput.files[0];
  if (f) handleFile(f);
});

const stageStates = ['examples', 'preview', 'loading', 'result'];

function setStage(state) {
  if (!stageStates.includes(state)) return;
  stage.dataset.state = state;
  const showSample = (state === 'preview' || state === 'loading');
  sampleImg.style.display = showSample ? 'block' : 'none';
  sampleTag.style.display = showSample ? 'inline-block' : 'none';
  resultImg.style.display = state === 'result' && resultImg.src ? 'block' : 'none';
  previewHint.style.display = state === 'preview' ? 'block' : 'none';
  loadingHint.style.display = state === 'loading' ? 'block' : 'none';
  resultBar.style.display = state === 'result' ? 'flex' : 'none';
  resultDisclaimer.style.display = state === 'result' ? 'block' : 'none';
}

// 画布中的效果图跟随所选风格 + 场景
function updateSample() {
  sampleImg.src = '/examples/' + currentScene + '/' + currentPreset + '.jpg';
}
updateSample();

function selectStyle(preset) {
  currentPreset = preset;
  document.querySelectorAll('#stylePresets .preset-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.preset === preset));
  document.querySelectorAll('.ex-card').forEach(c =>
    c.classList.toggle('active', c.dataset.preset === preset));
  updateSample();
  if (stage.dataset.state === 'result') setStage('preview');
}

document.querySelectorAll('#stylePresets .preset-btn').forEach(btn => {
  btn.addEventListener('click', () => selectStyle(btn.dataset.preset));
});

// 右侧示例卡：点图即选风格
document.querySelectorAll('.ex-card').forEach(card => {
  card.addEventListener('click', () => selectStyle(card.dataset.preset));
});

// 场景切换：左栏选中态 + 右侧示例网格换图
function selectScene(scene) {
  currentScene = scene;
  document.querySelectorAll('#scenePresets .scene-btn').forEach(b =>
    b.classList.toggle('active', b.dataset.scene === scene));
  document.querySelectorAll('.ex-card').forEach(c => {
    const img = c.querySelector('img');
    const m = (img.getAttribute('src') || '').match(/\/examples\/[a-z]+\/([a-z]+\.jpg)$/);
    if (m) img.src = '/examples/' + scene + '/' + m[1];
  });
  updateSample();
}

document.querySelectorAll('#scenePresets .scene-btn').forEach(btn => {
  btn.addEventListener('click', () => selectScene(btn.dataset.scene));
});

// SEO landing pages can open the generator with their matching style preselected.
const requestedStyle = new URLSearchParams(window.location.search).get('style');
const requestedPreset = Array.from(document.querySelectorAll('#stylePresets [data-preset]'))
  .find(button => button.dataset.preset === requestedStyle);
if (requestedPreset) selectStyle(requestedStyle);

function backToPreview() {
  setStage('preview');
}
window.backToPreview = backToPreview;

async function handleFile(file) {
  const tr = t();
  if (!file.type.startsWith('image/')) {
    showError(tr.errType || 'Please upload an image.');
    return;
  }
  if (file.size > 5 * 1024 * 1024) {
    showError(tr.errSize || 'Image must be under 5MB.');
    return;
  }

  selectedOriginalFile = file;
  const compressed = await compressImage(file, 512);
  selectedFile = compressed;
  const url = URL.createObjectURL(compressed);
  previewThumb.src = url;
  preview.style.display = 'flex';
  uploadZone.style.display = 'none';
  generateBtn.disabled = false;
  errorEl.style.display = 'none';
  setStage('preview');
}

function compressImage(file, maxSize) {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSize || height > maxSize) {
          if (width > height) { height = Math.round((height / width) * maxSize); width = maxSize; }
          else { width = Math.round((width / height) * maxSize); height = maxSize; }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);
        canvas.toBlob((blob) => {
          resolve(new File([blob], 'image.png', { type: 'image/png' }));
        }, 'image/png');
      };
      img.src = e.target.result;
    };
    reader.readAsDataURL(file);
  });
}

function clearImage() {
  selectedFile = null;
  selectedOriginalFile = null;
  fileInput.value = '';
  preview.style.display = 'none';
  uploadZone.style.display = '';
  resultImg.removeAttribute('src');
  generateBtn.disabled = true;
  setStage('examples');
}

async function generate() {
  const tr = t();
  const base = (window.__i18n && window.__i18n.base) || '';

  if (!selectedFile) {
    showError(tr.errNoFile || 'Please upload a photo first.');
    return;
  }

  const usage = getDailyUsage();
  if (usage.count >= DAILY_CLIENT_LIMIT) {
    setStage('preview');
    showError(tr.dailyLimitReached || "You've used all 3 generations available on this browser today. Come back after 00:00 UTC.");
    updateDailyLimitNotice();
    return;
  }

  errorEl.style.display = 'none';
  generateBtn.disabled = true;
  setStage('loading');

  try {
    const formData = new FormData();
    formData.append('style', currentPreset);
    formData.append('scene', currentScene);
    formData.append('image_0', selectedFile);
    if (selectedOriginalFile) formData.append('source_image', selectedOriginalFile);
    formData.append('save_for_analysis', document.getElementById('saveForAnalysis')?.checked ? '1' : '0');

    const res = await fetch(base + '/api/generate', {
      method: 'POST',
      body: formData
    });

    if (res.status === 429) {
      setStage('preview');
      let code429 = '';
      try { code429 = (await res.json()).code || ''; } catch (e) {}
      if (code429 === 'QUOTA_EXCEEDED') {
        showError(tr.errQuota || "Today's free quota is used up. Please come back tomorrow.");
      } else {
        showError(tr.errRateLimit || 'Too many requests. Please wait a minute.');
      }
      return;
    }

    const data = await res.json();
    if (!res.ok || !data.image) {
      setStage('preview');
      if (data.code === 'FLAGGED') {
        showError(tr.errFlagged || 'This photo was blocked by the image safety filter. '
          + 'Please try again, or upload a different photo.');
        return;
      }
      const detail = data.code ? ' (' + data.code + ')' : '';
      showError((data.error || (tr.errGeneric || 'Generation failed.')) + detail);
      return;
    }

    recordDailyUsage();
        resultImg.src = 'data:image/png;base64,' + data.image;
    setStage('result');
    if (window.innerWidth <= 900) stage.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  } catch (err) {
    console.error(err);
    setStage('preview');
    showError(tr.errNetwork || 'Network error. Please try again.');
  } finally {
    generateBtn.disabled = false;
  }
}

function downloadResult() {
  const img = resultImg;
  if (!img.src) return;
  const a = document.createElement('a');
  a.href = img.src;
  a.download = '3d-figurine-' + Date.now() + '.png';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

// Prompt ideas 卡片一键复制
function copyPrompt(btn) {
  const code = btn.closest('.prompt-card').querySelector('.prompt-text');
  const text = code.textContent.trim();
  const tr = t();
  const done = () => {
    btn.textContent = tr.promptCopied || 'Copied!';
    btn.classList.add('copied');
    setTimeout(() => {
      btn.textContent = tr.promptCopy || 'Copy';
      btn.classList.remove('copied');
    }, 1600);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => {});
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) {}
    document.body.removeChild(ta);
  }
}
window.copyPrompt = copyPrompt;

function showError(msg) {
  errorEl.textContent = msg;
  errorEl.style.display = 'block';
}

function t() { return (window.__i18n && window.__i18n.t) || {}; }

updateDailyLimitNotice();

window.generate = generate;
window.clearImage = clearImage;
window.downloadResult = downloadResult;