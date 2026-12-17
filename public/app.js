let state = {
  buckets: [],
  activeBucket: '',
  prefix: '',
  search: '',
  searchAll: false
};

let appConfig = {
  mode: 'local',
  maxUploadMB: 50
};

const bucketListEl = document.getElementById('bucketList');
const storageFooterEl = document.getElementById('storageFooter');
const breadcrumbEl = document.getElementById('breadcrumb');
const dropTargetEl = document.getElementById('dropTarget');
const itemContainerEl = document.getElementById('itemContainer');
const searchInputEl = document.getElementById('searchInput');
const searchAllEl = document.getElementById('searchAll');
const fileInputEl = document.getElementById('fileInput');
const dropZoneEl = document.getElementById('dropZone');
const toastEl = document.getElementById('toast');

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  setTimeout(() => toastEl.classList.remove('show'), 2500);
}

function formatBytes(bytes = 0) {
  if (bytes === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

function sanitizeFileName(name = '') {
  return name.trim().replace(/[^a-zA-Z0-9._-]/g, '-').replace(/^\.+/, '');
}

async function loadConfig() {
  try {
    const res = await fetch('/api/config');
    appConfig = await res.json();
  } catch (e) {
    // Tetap pakai nilai default lokal 50 MB
  }
}

async function loadBuckets(keepActive = true) {
  const res = await fetch('/api/buckets');
  const data = await res.json();
  state.buckets = data.buckets || [];

  if (!keepActive || !state.buckets.some((b) => b.name === state.activeBucket)) {
    state.activeBucket = state.buckets[0]?.name || '';
    state.prefix = '';
  }

  renderBuckets();
  if (state.activeBucket) await loadItems();
  else itemContainerEl.innerHTML = '<p class="empty-text">Belum ada bucket. Klik "Buat bucket".</p>';
}

function renderBuckets() {
  let totalBytes = 0;
  bucketListEl.innerHTML = '';

  state.buckets.forEach((b) => {
    totalBytes += b.size || 0;
    const li = document.createElement('li');
    li.className = `bucket-item ${b.name === state.activeBucket ? 'active' : ''}`;
    li.innerHTML = `<span>${b.name}</span><span class="bucket-count">${b.count}</span>`;
    li.onclick = () => {
      state.activeBucket = b.name;
      state.prefix = '';
      state.search = '';
      searchInputEl.value = '';
      renderBuckets();
      loadItems();
    };
    bucketListEl.appendChild(li);
  });

  storageFooterEl.textContent = `Total terpakai: ${formatBytes(totalBytes)} di ${state.buckets.length} bucket`;
}

function renderBreadcrumb() {
  if (!state.activeBucket) {
    breadcrumbEl.textContent = 'Pilih bucket';
    dropTargetEl.textContent = '-';
    return;
  }

  if (state.search && state.searchAll) {
    breadcrumbEl.textContent = `Hasil pencarian "${state.search}" di semua bucket`;
    dropTargetEl.textContent = `${state.activeBucket}/${state.prefix ? state.prefix + '/' : ''}`;
    return;
  }

  const parts = state.prefix ? state.prefix.split('/').filter(Boolean) : [];
  let html = `<span data-prefix="">${state.activeBucket}/</span>`;
  let acc = '';
  parts.forEach((p) => {
    acc = acc ? `${acc}/${p}` : p;
    html += ` <span data-prefix="${acc}">${p}/</span>`;
  });

  breadcrumbEl.innerHTML = html;
  breadcrumbEl.querySelectorAll('span').forEach((el) => {
    el.onclick = () => {
      state.prefix = el.dataset.prefix;
      loadItems();
    };
  });

  dropTargetEl.textContent = `${state.activeBucket}/${state.prefix ? state.prefix + '/' : ''}`;
}

async function loadItems() {
  renderBreadcrumb();
  if (!state.activeBucket && !state.searchAll) return;

  const url =
    state.search && state.searchAll
      ? `/api/search?q=${encodeURIComponent(state.search)}`
      : `/api/buckets/${encodeURIComponent(state.activeBucket)}/items?prefix=${encodeURIComponent(state.prefix)}&q=${encodeURIComponent(state.search)}`;

  const res = await fetch(url);
  const data = await res.json();
  const items = data.items || [];

  if (!items.length) {
    itemContainerEl.innerHTML = state.search
      ? `<p class="empty-text">Tidak ditemukan file untuk kata kunci "${state.search}".</p>`
      : '<p class="empty-text">Folder ini kosong. Unggah file atau buat folder baru.</p>';
    return;
  }

  const rows = items
    .map((item) => {
      if (item.type === 'folder') {
        const cleanPath = item.path.replace(/\/$/, '');
        return `
          <tr>
            <td>
              <div class="item-name" data-folder="${cleanPath}">
                <span>📁</span><span>${item.name}/</span>
              </div>
            </td>
            <td>Folder</td>
            <td>${formatBytes(item.size)}</td>
            <td>
              <div class="row-actions">
                <button class="link-btn delete" data-delete-folder="${cleanPath}">Hapus</button>
              </div>
            </td>
          </tr>`;
      }
      const locationLabel = state.searchAll
        ? `${item.bucket}/${item.path}`
        : item.path;
      return `
        <tr>
          <td>
            <div class="item-name">
              <span>📄</span><span>${item.name}</span>
            </div>
            ${state.search ? `<small style="color:#6b7280">${locationLabel}</small>` : ''}
          </td>
          <td>File</td>
          <td>${formatBytes(item.size)}</td>
          <td>
            <div class="row-actions">
              <a class="link-btn" href="${item.url}" target="_blank">Unduh</a>
              <button class="link-btn delete" data-delete="${item.path}" data-bucket="${item.bucket || state.activeBucket}">Hapus</button>
            </div>
          </td>
        </tr>`;
    })
    .join('');

  itemContainerEl.innerHTML = `
    <table class="item-table">
      <thead>
        <tr>
          <th>Nama</th>
          <th>Tipe</th>
          <th>Ukuran</th>
          <th>Aksi</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;

  itemContainerEl.querySelectorAll('[data-folder]').forEach((el) => {
    el.onclick = () => {
      state.prefix = el.dataset.folder;
      loadItems();
    };
  });

  itemContainerEl.querySelectorAll('[data-delete-folder]').forEach((el) => {
    el.onclick = async () => {
      const target = el.dataset.deleteFolder;
      if (!confirm(`Hapus folder "${target}/" beserta seluruh file di dalamnya?`)) return;
      await fetch(
        `/api/buckets/${encodeURIComponent(state.activeBucket)}/folder?path=${encodeURIComponent(target)}`,
        { method: 'DELETE' }
      );
      showToast('Folder berhasil dihapus');
      await loadBuckets(true);
    };
  });

  itemContainerEl.querySelectorAll('[data-delete]').forEach((el) => {
    el.onclick = async () => {
      const target = el.dataset.delete;
      const targetBucket = el.dataset.bucket || state.activeBucket;
      if (!confirm(`Hapus file "${target}"?`)) return;
      await fetch(
        `/api/buckets/${encodeURIComponent(targetBucket)}/file?path=${encodeURIComponent(target)}`,
        { method: 'DELETE' }
      );
      showToast('File berhasil dihapus');
      await loadBuckets(true);
    };
  });
}

async function uploadFiles(fileList) {
  if (!state.activeBucket || !fileList.length) return;
  const maxBytes = (appConfig.maxUploadMB || 50) * 1024 * 1024;

  for (const file of fileList) {
    if (file.size > maxBytes) {
      showToast(`"${file.name}" melebihi batas ${appConfig.maxUploadMB} MB`);
      return;
    }

    if (appConfig.mode === 'blob') {
      try {
        showToast(`Mengunggah ${file.name}...`);
        const { upload } = await import('https://esm.sh/@vercel/blob@0.27.0/client');
        const safeName = sanitizeFileName(file.name);
        const relPath = state.prefix ? `${state.prefix}/${safeName}` : safeName;
        await upload(`${state.activeBucket}/${relPath}`, file, {
          access: 'public',
          handleUploadUrl: '/api/blob/upload',
          multipart: file.size > 4 * 1024 * 1024
        });
      } catch (err) {
        showToast(err.message || 'Gagal mengunggah ke Vercel Blob');
        return;
      }
    } else {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('prefix', state.prefix);
      const res = await fetch(`/api/buckets/${encodeURIComponent(state.activeBucket)}/upload`, {
        method: 'POST',
        body: fd
      });
      if (!res.ok) {
        const err = await res.json();
        showToast(err.error || 'Gagal mengunggah file');
        return;
      }
    }
  }

  showToast(`${fileList.length} file berhasil diunggah`);
  await loadBuckets(true);
}

// Event Tombol
document.getElementById('btnCreateBucket').onclick = async () => {
  const name = prompt('Masukkan nama bucket baru (contoh: bucket-ujian):');
  if (!name) return;
  const res = await fetch('/api/buckets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name })
  });
  const data = await res.json();
  if (!res.ok) return showToast(data.error || 'Gagal membuat bucket');
  state.activeBucket = data.name;
  state.prefix = '';
  showToast(`Bucket "${data.name}" dibuat`);
  await loadBuckets(true);
};

document.getElementById('btnNewFolder').onclick = async () => {
  if (!state.activeBucket) return;
  const name = prompt('Masukkan nama folder baru (contoh: Data_Mahasiswa):');
  if (!name) return;
  const res = await fetch(`/api/buckets/${encodeURIComponent(state.activeBucket)}/folders`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ prefix: state.prefix, name })
  });
  if (!res.ok) return showToast('Gagal membuat folder');
  showToast(`Folder "${name}" dibuat`);
  await loadItems();
};

document.getElementById('btnUpload').onclick = () => fileInputEl.click();
fileInputEl.onchange = async () => {
  await uploadFiles(fileInputEl.files);
  fileInputEl.value = '';
};

document.getElementById('btnDeleteBucket').onclick = async () => {
  if (!state.activeBucket) return;
  if (!confirm(`Hapus bucket "${state.activeBucket}" beserta seluruh isinya?`)) return;
  await fetch(`/api/buckets/${encodeURIComponent(state.activeBucket)}`, {
    method: 'DELETE'
  });
  showToast(`Bucket "${state.activeBucket}" dihapus`);
  await loadBuckets(false);
};

// Pencarian file
let searchTimer;
searchInputEl.oninput = () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.search = searchInputEl.value.trim();
    loadItems();
  }, 200);
};

searchAllEl.onchange = () => {
  state.searchAll = searchAllEl.checked;
  if (state.search) loadItems();
};

// Drag & Drop
dropZoneEl.ondragover = (e) => {
  e.preventDefault();
  dropZoneEl.classList.add('dragover');
};
dropZoneEl.ondragleave = () => dropZoneEl.classList.remove('dragover');
dropZoneEl.ondrop = async (e) => {
  e.preventDefault();
  dropZoneEl.classList.remove('dragover');
  await uploadFiles(e.dataTransfer.files);
};

loadConfig().then(() => loadBuckets(false));
